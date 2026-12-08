"""Cargo shipments between sites: planes, ships and trucks.

Real lead times are days; the demo plays them compressed (1 day = DAY_SECONDS simulated
seconds, clamped) so a shipment is visible for 20 to 150 seconds. The UI shows the real ETA
alongside the demo clock.
"""
import math
from collections import deque
from typing import Deque, Dict, List, Optional

from . import routes

DAY_SECONDS = 6.0
MIN_DURATION, MAX_DURATION = 20.0, 150.0
MAX_ACTIVE = 24
LOAD_SECONDS = 8.0  # a ship or plane sits at its berth/apron this long, loading, before it departs
PAD_WAIT_MAX = 30.0  # a shipment waits at most this long for a busy berth/apron, then goes anyway
RECENT_KEEP = 20
QUEUE_MAX = 100

STATUS_CODES = {"loading": 0, "in_transit": 1, "waiting": 2, "berthed": 3, "arrived": 4}


def haversine_km(a: dict, b: dict) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a["lat"], a["lng"], b["lat"], b["lng"]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(h))


def polyline_km(points: List[tuple]) -> float:
    total = 0.0
    for p, q in zip(points, points[1:]):
        total += haversine_km({"lat": p[0], "lng": p[1]}, {"lat": q[0], "lng": q[1]})
    return total


def pick_mode(src: dict, dst: dict, urgency: str) -> str:
    """truck | ship | plane. First rule that matches wins (see the plan for the reasoning)."""
    km = haversine_km(src, dst)
    if src.get("truck_group") == dst.get("truck_group") and km <= 2500:
        return "truck"
    if urgency == "high" and src["caps"]["airfield"] and dst["caps"]["airfield"]:
        return "plane"
    if src["caps"]["port"] and dst["caps"]["port"] and km >= 1500:
        return "ship"
    if src["caps"]["airfield"] and dst["caps"]["airfield"]:
        return "plane"
    return "truck"  # no intermodal chains in the demo


def route_for(src: dict, dst: dict, mode: str) -> List[List[float]]:
    """Waypoints [lat, lng] from src to dst. Planes use the bare endpoints (a great circle)."""
    ends = [(src["lat"], src["lng"]), (dst["lat"], dst["lng"])]
    found: Optional[list] = None
    if mode == "ship":
        found = routes.lookup(routes.SEA, src["id"], dst["id"])
    elif mode == "truck":
        found = routes.lookup(routes.ROAD, src["id"], dst["id"])
    return [list(p) for p in (found or ends)]


def natural_days(mode: str, src: dict, dst: dict, route: List[List[float]]) -> float:
    """How long the trip would really take, used when no real lead time is given."""
    km = haversine_km(src, dst)
    if mode == "truck":
        return round(max(0.5, km / 800.0), 1)
    if mode == "ship":
        return round(polyline_km([tuple(p) for p in route]) / 650.0, 1)
    return round(0.5 + km / 12000.0, 1)


def duration_for(real_days: float) -> float:
    return max(MIN_DURATION, min(MAX_DURATION, real_days * DAY_SECONDS))


class ShipmentBook:
    """The active shipments, the last few arrivals and the launch queue (all bounded).

    `pads` says which sites have a berth (ships) or an apron (planes): {site_id: {"ship": bool,
    "plane": bool}}. A ship or plane leaving such a site first LOADS at the pad for LOAD_SECONDS,
    one vehicle per pad; a shipment that finds the pad busy waits in the queue, but never more
    than PAD_WAIT_MAX. Trucks and sites without pads depart at once.
    """

    def __init__(self, pads: Optional[Dict[str, Dict[str, bool]]] = None):
        self.pads = pads or {}
        self.pad_busy: Dict[tuple, dict] = {}  # (site, mode) -> the shipment loading there
        self._waiting_since: Dict[int, float] = {}  # id(queued shipment) -> when it started waiting
        self.active: List[dict] = []
        self.recent: Deque[dict] = deque(maxlen=RECENT_KEEP)
        self.queue: Deque[dict] = deque(maxlen=QUEUE_MAX)
        self.dropped = 0  # launches lost because the queue was full
        self.seq = 0
        self.created: List[dict] = []  # new since the last state frame (the `sn` frame key)

    def request(self, shipment: dict) -> None:
        """Ask for a launch. It starts at once if there is room, else it waits in the queue."""
        if len(self.queue) == QUEUE_MAX:
            self.dropped += 1
        self.queue.append(shipment)

    def _pad_key(self, s: dict) -> Optional[tuple]:
        if self.pads.get(s.get("from_site"), {}).get(s.get("mode")):
            return (s["from_site"], s["mode"])
        return None

    def start_queued(self, t: float) -> List[dict]:
        """Start queued shipments that have room (and a free pad); returns those started now."""
        started, still_waiting = [], deque(maxlen=QUEUE_MAX)
        for s in list(self.queue):
            key = self._pad_key(s)
            busy = key is not None and key in self.pad_busy
            if busy:
                since = self._waiting_since.setdefault(id(s), t)
                busy = t - since < PAD_WAIT_MAX  # after the limit it departs without waiting
            if len(self.active) >= MAX_ACTIVE or busy:
                still_waiting.append(s)
                continue
            self._waiting_since.pop(id(s), None)
            self.seq += 1
            s.update({"id": f"shp-{self.seq:04d}", "progress": 0.0})
            if key is None:
                s.update({"status": "in_transit", "depart": round(t, 2)})
            else:
                s.update({"status": "loading", "depart": round(t + LOAD_SECONDS, 2)})
                self.pad_busy[key] = s
            self.active.append(s)
            self.created.append(s)
            started.append(s)
        self.queue = still_waiting
        return started

    def advance(self, t: float) -> tuple:
        """Move every active shipment along. Returns (arrived, departed): the ones that finished
        their trip, and the ones that finished loading and left their pad, this step."""
        arrived, departed = [], []
        for s in list(self.active):
            if s["status"] == "loading":
                if t < s["depart"]:
                    continue
                s["status"] = "in_transit"
                key = self._pad_key(s)
                if key and self.pad_busy.get(key) is s:
                    del self.pad_busy[key]
                departed.append(s)
            s["progress"] = round(max(0.0, min(1.0, (t - s["depart"]) / s["duration"])), 4)
            if s["progress"] >= 1.0:
                s["status"] = "arrived"
                self.active.remove(s)
                self.recent.append(s)
                arrived.append(s)
        return arrived, departed

    def frame(self) -> Dict[str, list]:
        """Compact frame data: progress of the active ones, full records of the new ones."""
        out = {
            "sh": [[s["id"], s["progress"], STATUS_CODES[s["status"]]] for s in self.active],
            "sn": [dict(s) for s in self.created],
        }
        self.created = []
        return out

    def listing(self) -> Dict[str, list]:
        return {"active": [dict(s) for s in self.active], "recent": [dict(s) for s in reversed(self.recent)]}
