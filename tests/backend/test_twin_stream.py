"""
Tests for the Digital Twin live stream (Server-Sent Events).
"""
import json

import pytest

from twin import stream as twin_stream
from twin.stream import MAX_SUBSCRIBERS, event_stream, format_sse, hub


def _parse(chunks):
    """Split SSE text into [(id, event, data)]; comments and retry lines are skipped."""
    out = []
    for block in "".join(chunks).split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line and not line.startswith(":"))
        if "event" in fields:
            out.append((fields.get("id"), fields["event"], json.loads(fields["data"])))
    return out


class TestFormat:
    def test_format_sse_with_id(self):
        assert format_sse("event", {"a": 1}, 7) == 'id: 7\nevent: event\ndata: {"a":1}\n\n'

    def test_format_sse_without_id(self):
        assert format_sse("state", {"a": 1}) == 'event: state\ndata: {"a":1}\n\n'


class TestStreamGenerator:
    async def test_hello_then_frames_then_clean_unsubscribe(self):
        sub = hub.subscribe()
        hub.tick(200)
        chunks = [c async for c in event_stream(sub, None, max_events=3, heartbeat=0.1)]
        messages = _parse(chunks)

        assert chunks[0] == "retry: 3000\n\n"
        assert messages[0][1] == "hello"
        assert {m[1] for m in messages} <= {"hello", "state", "event"}
        events = [m for m in messages if m[1] == "event"]
        assert len(events) == 3
        assert all(m[0] == str(m[2]["seq"]) for m in events)  # SSE id == event seq
        assert hub.subscribers == []  # unsubscribed in `finally`

    async def test_state_frames_have_no_id(self):
        sub = hub.subscribe()
        hub.tick(200)
        chunks = [c async for c in event_stream(sub, None, max_events=1, heartbeat=0.1)]
        assert all(m[0] is None for m in _parse(chunks) if m[1] == "state")

    async def test_heartbeat_when_idle(self):
        sub = hub.subscribe()
        gen = event_stream(sub, None, heartbeat=0.05)
        await gen.__anext__()  # retry
        await gen.__anext__()  # hello
        assert await gen.__anext__() == ": hb\n\n"
        await gen.aclose()
        assert hub.subscribers == []  # closing mid-stream also unsubscribes

    async def test_disconnect_stops_the_stream(self):
        sub = hub.subscribe()

        async def gone():
            return True

        chunks = [c async for c in event_stream(sub, None, is_disconnected=gone, heartbeat=0.1)]
        assert len(chunks) == 2  # retry + hello, then it stops
        assert hub.subscribers == []

    async def test_state_frames_are_coalesced_without_losing_rack_changes(self):
        """A subscriber keeps one state frame, with the rack changes of every frame it replaced."""
        sub = hub.subscribe()
        changed = {}
        for _ in range(300):
            events, state = hub.sim.step(0.25)
            for site in state["sites"].values():
                changed.update({r[0]: (r[1], r[2]) for r in site["r"]})
            hub.publish(events, state)
        assert sub.state is not None
        merged = {r[0]: (r[1], r[2]) for site in sub.state["sites"].values() for r in site["r"]}
        assert merged == changed
        assert len(sub.events) <= twin_stream.QUEUE_SIZE and not sub.overflowed

    async def test_replay_from_last_event_id(self):
        hub.tick(100)
        latest = hub.sim.seq
        sub = hub.subscribe()
        chunks = [c async for c in event_stream(sub, latest - 4, max_events=4, heartbeat=0.1)]
        ids = [int(m[0]) for m in _parse(chunks) if m[1] == "event"]
        assert ids == list(range(latest - 3, latest + 1))

    async def test_too_old_last_event_id_gets_reset(self):
        hub.tick(4000)  # far more events than the ring buffer holds
        assert hub.sim.events[0]["seq"] > 10
        sub = hub.subscribe()
        calls = {"n": 0}

        async def disconnect_after_reset():
            calls["n"] += 1
            return True

        chunks = [c async for c in event_stream(sub, 1, is_disconnected=disconnect_after_reset, heartbeat=0.1)]
        kinds = [m[1] for m in _parse(chunks)]
        assert kinds == ["hello", "reset"]

    async def test_slow_client_is_reset_not_silently_dropped(self):
        sub = hub.subscribe()
        hub.tick(2000)  # nobody reads for ~8 simulated minutes: events would be lost
        assert sub.overflowed
        assert len(sub.events) <= twin_stream.QUEUE_SIZE
        chunks = [c async for c in event_stream(sub, None, heartbeat=0.1)]
        assert _parse(chunks)[-1][1] == "reset"


class TestStreamEndpoint:
    def test_stream_headers_and_replay(self, client):
        hub.tick(100)
        latest = hub.sim.seq
        with client.stream("GET", "/api/twin/stream?max_events=3", headers={"Last-Event-ID": str(latest - 3)}) as r:
            assert r.status_code == 200
            assert r.headers["content-type"].startswith("text/event-stream")
            assert r.headers["cache-control"] == "no-cache"
            body = "".join(r.iter_text())
        events = [m for m in _parse([body]) if m[1] == "event"]
        assert [int(m[0]) for m in events] == [latest - 2, latest - 1, latest]

    def test_last_id_query_param_works_like_the_header(self, client):
        hub.tick(100)
        latest = hub.sim.seq
        with client.stream("GET", f"/api/twin/stream?max_events=2&last_id={latest - 2}") as r:
            body = "".join(r.iter_text())
        assert [int(m[0]) for m in _parse([body]) if m[1] == "event"] == [latest - 1, latest]

    def test_subscriber_cap_returns_503(self, client):
        for _ in range(MAX_SUBSCRIBERS):
            hub.subscribe()
        response = client.get("/api/twin/stream?max_events=1")
        assert response.status_code == 503
        assert "too many" in response.json()["detail"].lower()

    def test_snapshot_reflects_live_state(self, client):
        before = client.get("/api/twin/snapshot").json()
        hub.tick(400)
        after = client.get("/api/twin/snapshot").json()
        assert after["seq"] > before["seq"]
        assert after["sim_time"] > before["sim_time"]
        assert len(after["recent_events"]) <= 50
        moved = [v for s in after["sites"] for v in s["vehicles"]]
        assert moved and all(set(v) >= {"id", "kind", "x", "z", "heading"} for v in moved)
