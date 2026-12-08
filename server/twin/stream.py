"""Server-Sent Events hub for the Digital Twin.

One shared simulation is ticked while at least one browser is watching, and its frames are
fanned out to every subscriber. Design points:
- `state` frames (vehicle poses, 4 per second) are coalesced: a subscriber only ever keeps
  the newest one (rack stock changes inside skipped frames are merged, never lost).
  `event` frames are never dropped silently; a client that falls more than QUEUE_SIZE events
  behind is disconnected with a `reset` and refetches a snapshot.
- Events carry an SSE `id:` (their seq) so a reconnecting browser sends `Last-Event-ID`
  and gets the events it missed from a bounded ring buffer.
- The tick only runs while someone is subscribed, so an idle server does no work.
"""
import asyncio
import json
import os
from collections import deque
from typing import AsyncIterator, Awaitable, Callable, List, Optional

from .simulator import TwinSimulator

TICK = 0.25  # seconds of simulated time per tick, played back in real time
HEARTBEAT = 15.0
MAX_SUBSCRIBERS = 20
MAX_NEW_SHIPMENTS = 24  # bound on new-shipment records held for a slow subscriber
QUEUE_SIZE = 256  # more than the ring buffer: a client that far behind cannot be replayed anyway


class TooManySubscribers(Exception):
    pass


def format_sse(kind: str, data: dict, event_id: Optional[int] = None) -> str:
    """One SSE message. Compact JSON on a single `data:` line."""
    head = f"id: {event_id}\n" if event_id is not None else ""
    return f"{head}event: {kind}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


class _Subscriber:
    def __init__(self):
        self.events: deque = deque()
        self.state: Optional[dict] = None
        self.wake = asyncio.Event()
        self.overflowed = False

    def push_events(self, events: List[dict]) -> None:
        for event in events:
            if len(self.events) >= QUEUE_SIZE:
                self.overflowed = True  # an event would be lost: have the client resync instead
                return
            self.events.append(event)

    def merge_state(self, frame: dict) -> None:
        """Keep only the newest state frame, folding in rack changes from frames it replaces."""
        if self.state is not None:
            for sid, site in frame["sites"].items():
                carried = {r[0]: r for r in self.state["sites"][sid]["r"]}
                carried.update({r[0]: r for r in site["r"]})
                site["r"] = list(carried.values())
            # New shipments inside skipped frames must not be lost (`sh` progress is just the latest)
            frame["sn"] = (self.state.get("sn", []) + frame.get("sn", []))[-MAX_NEW_SHIPMENTS:]
            # Factory frames: people are just the latest; changed cells union by id; line KPIs the latest seen
            for fid, fac in frame.get("fac", {}).items():
                old = self.state.get("fac", {}).get(fid)
                if not old:
                    continue
                cells = {c[0]: c for c in old["c"]}
                cells.update({c[0]: c for c in fac["c"]})
                fac["c"] = list(cells.values())
                if "l" not in fac and "l" in old:
                    fac["l"] = old["l"]
        self.state = frame


class EventHub:
    def __init__(self):
        self._sim: Optional[TwinSimulator] = None
        self.subscribers: List[_Subscriber] = []
        self._task: Optional[asyncio.Task] = None

    # The simulator is built lazily so tests (and `mock_data` overrides) see fresh data
    @property
    def sim(self) -> TwinSimulator:
        if self._sim is None:
            self._sim = TwinSimulator(seed=int(os.getenv("TWIN_SEED", "42")))
        return self._sim

    def reset(self) -> None:
        self._sim = None
        self.subscribers.clear()

    # -------------------------------------------------------------- subscribers

    def subscribe(self) -> _Subscriber:
        if len(self.subscribers) >= MAX_SUBSCRIBERS:
            raise TooManySubscribers()
        sub = _Subscriber()
        self.subscribers.append(sub)
        return sub

    def unsubscribe(self, sub: _Subscriber) -> None:
        if sub in self.subscribers:
            self.subscribers.remove(sub)

    def publish(self, events: List[dict], state: dict) -> None:
        for sub in list(self.subscribers):
            sub.push_events(events)
            # Each subscriber gets its own copy: merging mutates the frame it keeps
            sub.merge_state(json.loads(json.dumps(state)) if len(self.subscribers) > 1 else state)
            sub.wake.set()

    # ------------------------------------------------------------------- ticking

    def start(self) -> asyncio.Task:
        self._task = asyncio.create_task(self._run())
        return self._task

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run(self) -> None:
        while True:
            if self.subscribers:
                events, state = self.sim.step(TICK)
                self.publish(events, state)
                await asyncio.sleep(TICK)
            else:
                await asyncio.sleep(0.5)

    def tick(self, steps: int = 1) -> None:
        """Advance the simulation by hand and publish (used by tests and demos)."""
        for _ in range(steps):
            events, state = self.sim.step(TICK)
            self.publish(events, state)


hub = EventHub()


async def event_stream(
    sub: _Subscriber,
    last_event_id: Optional[int],
    max_events: int = 0,
    is_disconnected: Optional[Callable[[], Awaitable[bool]]] = None,
    heartbeat: float = HEARTBEAT,
) -> AsyncIterator[str]:
    """The SSE body for one subscriber. Always unsubscribes when the client goes away."""
    sim = hub.sim
    sent = 0
    try:
        yield "retry: 3000\n\n"
        yield format_sse("hello", {"seq": sim.seq, "sim_time": sim.sim_time})
        if last_event_id is not None:
            oldest = sim.events[0]["seq"] if sim.events else sim.seq + 1
            if last_event_id < oldest - 1 and last_event_id < sim.seq:
                # Too far behind the ring buffer: tell the client to refetch the snapshot
                yield format_sse("reset", {"seq": sim.seq})
            else:
                for event in list(sim.events):
                    if event["seq"] > last_event_id:
                        yield format_sse("event", event, event["seq"])
                        sent += 1
                        if max_events and sent >= max_events:
                            return
        while True:
            if is_disconnected is not None and await is_disconnected():
                return
            if sub.overflowed:
                yield format_sse("reset", {"seq": sim.seq})
                return
            if not sub.events and sub.state is None:
                sub.wake.clear()
                try:
                    await asyncio.wait_for(sub.wake.wait(), timeout=heartbeat)
                except asyncio.TimeoutError:
                    yield ": hb\n\n"  # keeps proxies from closing an idle connection
                continue
            while sub.events:
                event = sub.events.popleft()
                yield format_sse("event", event, event["seq"])
                sent += 1
                if max_events and sent >= max_events:
                    return
            if sub.state is not None:
                frame, sub.state = sub.state, None
                yield format_sse("state", frame)
    finally:
        hub.unsubscribe(sub)
