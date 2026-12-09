"""Cargo shipments between sites: planes, ships and trucks.

Real lead times are days; the demo plays them compressed (1 day = DAY_SECONDS simulated
seconds, clamped) so a shipment is visible for 75 s to 8 minutes (a transoceanic ship takes
minutes, a plane about a minute: roughly 3x faster than a ship on the same lane). The UI shows
the real ETA alongside the demo clock.
"""
import math
from collections import deque
from typing import Deque, Dict, List, Optional

from . import routes

# v6: was 6.0 and 20-150 s, which put a plane at ~4 deg/s and a ship at ~1 deg/s on the globe
DAY_SECONDS = 15.0
MIN_DURATION, MAX_DURATION = 75.0, 480.0
MAX_ACTIVE = 24
# A ship or plane is "loading" this long (from the start of its approach to the quay / apron to
# the start of its departure). The client slides a ship in over 36 s and a plane over 12 s (SLIDE_MS in
# padProps.js) and fills the containers over the whole time.
LOAD_SECONDS = 60.0
# How long the pad stays reserved after the vehicle left, so the previous one clears the quay /
# apron before the next one starts its approach (the client's slide-out time; keep both in step)
PAD_CLEAR_SECONDS = {"ship": 36.0, "plane": 12.0}
# A shipment waits at most this long for a busy berth/apron; then it leaves without loading there (the
# production flow of a factory with a port is above what one berth can serve at this pace)
PAD_WAIT_MAX = 600.0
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
    # Baked routes are keyed by city (a warehouse is its own city): every building of a campus
    # shares its city's lanes; anything without a baked route falls back to the straight line
    a, b = src.get("city") or src["id"], dst.get("city") or dst["id"]
    if mode == "ship":
        found = routes.lookup(routes.SEA, a, b)
    elif mode == "truck":
        found = routes.lookup(routes.ROAD, a, b)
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
    than PAD_WAIT_MAX (then it departs without loading, never sharing the pad). After a vehicle leaves, the pad
    stays reserved for PAD_CLEAR_SECONDS while it clears the quay / apron. Trucks and sites without pads depart at once.
    """

    def __init__(self, pads: Optional[Dict[str, Dict[str, bool]]] = None):
        self.pads = pads or {}
        self.pad_busy: Dict[tuple, dict] = {}  # (site, mode) -> the shipment loading there
        self.pad_clear_at: Dict[tuple, float] = {}  # (site, mode) -> time the departed vehicle has cleared the pad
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
            busy = key is not None and (key in self.pad_busy or t < self.pad_clear_at.get(key, 0.0))
            if busy:
                since = self._waiting_since.setdefault(id(s), t)
                if t - since >= PAD_WAIT_MAX:
                    # After the limit it departs without loading: it never shares a busy pad
                    # (the pads are reserved for ~100 s now, so two loading at once would show)
                    busy, key = False, None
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
                    self.pad_clear_at[key] = t + PAD_CLEAR_SECONDS.get(s["mode"], 0.0)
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
