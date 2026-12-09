"""Deterministic warehouse operations simulator for the Digital Twin.

Pure logic: no I/O, no wall clock, no threads. `step(dt)` advances simulated time and
returns the events and the compact state frame produced by that step, so the same seed
always gives the same history (the tests rely on that).

Grounding in the real data (all read-only; nothing here ever mutates `mock_data`):
- outbound trucks cycle through the real Processing/Shipped orders of each site, and
  forklifts pick the order's SKUs that are really stocked at that site;
- inbound trucks restock the racks that are really low, and the backlog shortages;
- backordered orders raise warnings with their real order numbers.
Stock changes are a clamped `delta` on top of the real quantity (an overlay), so the
Inventory tab is never affected.
"""
import math
import random
import zlib
from collections import deque
from datetime import datetime, timedelta
from typing import Deque, Dict, List, Optional, Tuple

import mock_data
from . import enterprise as ent
from . import shipments as shp
from .factory_layout import build_factory_layout
from . import factory_sim
from .factory_sim import _Factory
from .sites import SITES, all_sites, build_layout, rack_status

SIM_START = datetime(2025, 10, 1, 8, 0, 0)
RACK_FACE = 1.8  # a vehicle stops this far (x) from a rack's centre, clear of its 2.4 m width
LANE_INSET = 3.5  # cross lane runs this far inside the dock wall
SPEED = {"forklift": 2.5, "agv": 1.6}  # metres per second
FORKLIFTS, AGVS = 3, 2
MAX_PICK_LINES = 3
# Seconds a truck takes to drive in / out of its dock (the client slides 24 m over the same time:
# ~3 m/s on average, was 4 s = ~6 m/s)
TRUCK_SLIDE_SECONDS = 8.0
RING_SIZE = 400  # shared by warehouse, shipment and (later) factory events


class _Vehicle:
    def __init__(self, vid: str, kind: str, home: Tuple[float, float]):
        self.id, self.kind, self.home = vid, kind, home
        self.x, self.z = home
        self.heading = 0.0
        self.path: Deque[Tuple[float, float]] = deque()
        self.job: Optional[dict] = None
        self.speed = SPEED[kind]

    @property
    def idle(self) -> bool:
        return self.job is None and not self.path


class _Truck:
    def __init__(self, tid: str, dock_id: str, kind: str):
        self.id, self.dock_id, self.kind = tid, dock_id, kind
        self.phase = "arriving"
        self.timer = TRUCK_SLIDE_SECONDS
        self.order_number: Optional[str] = None
        self.label: Optional[str] = None
        self.pending: List[str] = []  # rack ids still to be picked (outbound)
        self.job: Optional[dict] = None  # inbound delivery: {"rack": id|None, "qty": n, "name": str}
        self.started = False


class _Site:
    """Mutable simulation state of one warehouse."""

    def __init__(self, meta: dict, layout: dict, rng: random.Random):
        self.meta, self.rng = meta, rng
        self.racks: Dict[str, dict] = {r["id"]: dict(r) for r in layout["racks"]}
        for rack in self.racks.values():
            rack["base"] = rack["qty_live"]  # real quantity; qty_live = base + delta
            rack["delta"] = 0
            rack["last_status"] = rack["status"]
        self.rack_by_sku = {r["sku"]: r for r in self.racks.values() if r["sku"]}
        self.docks = layout["docks"]
        self.inbound = [d for d in self.docks if d["kind"] == "inbound"]
        self.outbound = [d for d in self.docks if d["kind"] == "outbound"]
        self.dock_truck: Dict[str, Optional[_Truck]] = {d["id"]: None for d in self.docks}
        xs = [r["x"] for r in self.racks.values()]
        self.far_x = max(xs) + 4.5  # a clear corridor outside the outermost aisle
        self.lane_in = self.inbound[0]["z"] - LANE_INSET
        self.lane_out = self.outbound[0]["z"] + LANE_INSET
        homes = [(round(-6 + 3 * i, 2), round(self.lane_in + 2.5, 2)) for i in range(FORKLIFTS + AGVS)]
        self.vehicles = [
            _Vehicle(f"{meta['id']}-fl{i + 1}", "forklift", homes[i]) for i in range(FORKLIFTS)
        ] + [
            _Vehicle(f"{meta['id']}-agv{i + 1}", "agv", homes[FORKLIFTS + i]) for i in range(AGVS)
        ]
        self.trucks: List[_Truck] = []
        self.truck_seq = 0
        self.queue: List[dict] = []  # real orders with at least one SKU stocked here
        self.queue_pos = 0
        self.backordered: List[dict] = []
        self.backlog: List[dict] = []
        self.backlog_pos = 0
        self.next_out = self.next_in = self.next_back = 0.0
        self.changed: set = set()  # rack ids whose live quantity changed since the last frame
        # Goods that just arrived by shipment: the next inbound trucks deliver these first
        self.pending_inbound: Deque[dict] = deque(maxlen=20)


class TwinSimulator:
    def __init__(self, seed: int = 42, warmup: float = 180.0, enterprise: bool = True):
        self.seed = seed
        self.t = 0.0
        self.seq = 0
        self.events: Deque[dict] = deque(maxlen=RING_SIZE)
        self.sites: Dict[str, _Site] = {}
        inventory, orders = mock_data.inventory_items, mock_data.orders
        for index, meta in enumerate(SITES):
            site = _Site(meta, build_layout(meta, inventory), random.Random(seed * 1000 + index))
            local = set(site.rack_by_sku)
            mine = sorted(
                (o for o in orders if o.get("warehouse") == meta["name"]),
                key=lambda o: (o.get("order_date", ""), o.get("order_number", "")),
            )
            site.queue = [
                o for o in mine
                if o["status"] in ("Processing", "Shipped") and any(i["sku"] in local for i in o["items"])
            ]
            site.backordered = [o for o in mine if o["status"] == "Backordered"]
            # The backlog has no warehouse (its orders are not in the orders table), so the
            # shortages are dealt out round-robin across the sites. Demo assumption.
            site.backlog = [b for n, b in enumerate(mock_data.backlog_items) if n % len(SITES) == index]
            site.next_out = 2.0 + 2.0 * index
            site.next_in = 10.0 + 3.0 * index
            site.next_back = 25.0 + 7.0 * index
            self.sites[meta["id"]] = site
        # Shipments between sites. `enterprise=False` drops the demo factories (warehouse-only history)
        self.meta = {s["id"]: s for s in (all_sites() if enterprise else SITES)}
        # Factories with a port or an airfield have a berth/apron where ships and planes load one at a time
        self.book = shp.ShipmentBook(pads={
            m["id"]: {"ship": m["caps"]["port"], "plane": m["caps"]["airfield"]}
            for m in self.meta.values() if m["kind"] == "factory"
        })
        self._order_cursor = 0  # how many of mock_data.submitted_orders have already launched shipments
        self._last_order = None  # the last order launched, to notice the list being cleared and refilled
        self._category = {i["sku"]: i["category"] for i in inventory}
        self._factories = [m for m in self.meta.values() if m["kind"] == "factory"]
        # Restocking origins hash over this pool only, never over every factory: the pool is the
        # original plants (restock_origin in enterprise.json), so adding demo plants to the file
        # leaves each supplier's origin (and so every seeded run) exactly as it was.
        defs = {d.id: d for d in ent.load_enterprise().factories}
        self._restock_pool = [m for m in self._factories if defs[m["id"]].restock_origin]
        # A city's caps are shared by its buildings (one quay / apron per campus): a plant with no
        # port of its own ships by sea through the port of a sibling in its city
        self._city_caps: Dict[str, dict] = {}
        for m in self._factories:
            caps = self._city_caps.setdefault(m["city"], {"port": False, "airfield": False})
            for k in caps:
                caps[k] = caps[k] or m["caps"][k]
        self.factory_sims: Dict[str, _Factory] = {}
        if enterprise:
            for n, definition in enumerate(ent.load_enterprise().factories):
                self.factory_sims[definition.id] = _Factory(
                    self.meta[definition.id], build_factory_layout(definition), seed)
        # Pre-roll (3 simulated minutes) so the first snapshot already shows trucks, moving vehicles,
        # shipments under way and the odd machine down: a first pallet takes about 100 s to appear
        steps = int(warmup / 0.25)
        for _ in range(steps):
            self.step(0.25)

    # ---------------------------------------------------------------- time / events

    @property
    def sim_time(self) -> str:
        return (SIM_START + timedelta(seconds=self.t)).isoformat(timespec="seconds")

    def _emit(self, out: List[dict], site, type_: str, severity: str, params: dict) -> None:
        """`site` is a warehouse _Site or a site id (factories and shipments have no _Site)."""
        self.seq += 1
        event = {
            "seq": self.seq, "t": self.sim_time, "site": site if isinstance(site, str) else site.meta["id"], "type": type_,
            "severity": severity, "text_key": f"twin.events.{type_}", "params": params,
        }
        self.events.append(event)
        out.append(event)

    # ---------------------------------------------------------------------- routing

    def _route_dock_to_rack(self, site: _Site, dock: dict, rack: dict) -> List[Tuple[float, float]]:
        lane = site.lane_in if dock["kind"] == "inbound" else site.lane_out
        fx = rack["x"] + RACK_FACE
        return [(dock["x"], lane), (fx, lane), (fx, rack["z"])]

    def _route_rack_to_dock(self, site: _Site, rack: dict, dock: dict) -> List[Tuple[float, float]]:
        lane = site.lane_in if dock["kind"] == "inbound" else site.lane_out
        fx = rack["x"] + RACK_FACE
        return [(fx, lane), (dock["x"], lane), (dock["x"], dock["z"] - math.copysign(1.5, dock["z"]))]

    def _route_home(self, site: _Site, v: _Vehicle) -> List[Tuple[float, float]]:
        """Back to the parking spot, round the outside of the racks when coming from the north."""
        if v.z < 0:
            return [(v.x, site.lane_out), (site.far_x, site.lane_out), (site.far_x, site.lane_in),
                    (v.home[0], site.lane_in), v.home]
        return [(v.x, site.lane_in), (v.home[0], site.lane_in), v.home]

    # --------------------------------------------------------------------- the step

    def step(self, dt: float) -> Tuple[List[dict], dict]:
        """Advance `dt` simulated seconds. Returns (events, state_frame)."""
        self.t += dt
        out: List[dict] = []
        for site in self.sites.values():
            self._spawn(site, out)
            self._assign_picks(site, out)
            self._move(site, dt, out)
            self._advance_trucks(site, dt, out)
        for fid, factory in self.factory_sims.items():
            meta = self.meta[fid]
            factory.step(
                self.t, dt,
                lambda type_, severity, params, fid=fid: self._emit(out, fid, type_, severity, params),
                lambda category, meta=meta: self._ship_pallet(meta, category, out),
            )
        self._shipments(out)
        return out, self.state_frame()

    def _free_dock(self, site: _Site, docks: List[dict]) -> Optional[dict]:
        return next((d for d in docks if site.dock_truck[d["id"]] is None), None)

    def _new_truck(self, site: _Site, dock: dict, kind: str) -> _Truck:
        site.truck_seq += 1
        truck = _Truck(f"{site.meta['id']}-tr{site.truck_seq}", dock["id"], kind)
        site.dock_truck[dock["id"]] = truck
        site.trucks.append(truck)
        return truck

    def _spawn(self, site: _Site, out: List[dict]) -> None:
        rng = site.rng
        if self.t >= site.next_out and site.queue:
            dock = self._free_dock(site, site.outbound)
            if dock:
                order = site.queue[site.queue_pos % len(site.queue)]
                site.queue_pos += 1
                lines = [i for i in order["items"] if i["sku"] in site.rack_by_sku][:MAX_PICK_LINES]
                truck = self._new_truck(site, dock, "outbound")
                truck.order_number, truck.label = order["order_number"], order.get("customer")
                truck.pending = [site.rack_by_sku[i["sku"]]["id"] for i in lines]
                self._emit(out, site, "truck.arrived", "info",
                           {"order": order["order_number"], "customer": order.get("customer"), "dock": dock["id"]})
                site.next_out = self.t + rng.uniform(9.0, 15.0)
        if self.t >= site.next_in:
            dock = self._free_dock(site, site.inbound)
            need = self._pick_need(site)
            if dock and need:
                truck = self._new_truck(site, dock, "inbound")
                truck.job = need
                truck.label = need["name"]
                self._emit(out, site, "truck.arrived", "info", {"dock": dock["id"], "sku": need["sku"], "name": need["name"]})
            site.next_in = self.t + rng.uniform(18.0, 28.0)
        if self.t >= site.next_back and site.backordered:
            order = site.backordered[int(self.t) % len(site.backordered)]
            local = next((i for i in order["items"] if i["sku"] in site.rack_by_sku), None)
            self._emit(out, site, "order.backordered", "warn", {
                "order": order["order_number"], "customer": order.get("customer"),
                "sku": local["sku"] if local else None, "name": local["name"] if local else None,
            })
            site.next_back = self.t + rng.uniform(55.0, 80.0)

    def _pick_need(self, site: _Site) -> Optional[dict]:
        """What the next inbound truck delivers: the emptiest low rack, else a backlog shortage."""
        if site.pending_inbound:  # goods that just arrived by shipment are delivered first
            item = site.pending_inbound.popleft()
            rack = site.rack_by_sku.get(item["sku"])
            return {"rack": rack["id"] if rack else None, "sku": item["sku"], "name": item["name"], "qty": item["qty"]}
        targeted = {t.job["rack"] for t in site.trucks if t.kind == "inbound" and t.job and t.job["rack"]}
        low = [r for r in site.racks.values()
               if r["sku"] and r["status"] != "ok" and r["id"] not in targeted]
        if low:
            rack = min(low, key=lambda r: (r["qty_live"] / max(r["reorder_point"], 1), r["id"]))
            qty = int(rack["reorder_point"] * 1.5)
            return {"rack": rack["id"], "sku": rack["sku"], "name": self._name(rack["sku"]), "qty": qty}
        if site.backlog:
            item = site.backlog[site.backlog_pos % len(site.backlog)]
            site.backlog_pos += 1
            return {"rack": None, "sku": item["item_sku"], "name": item["item_name"],
                    "qty": item["quantity_needed"] - item["quantity_available"]}
        return None

    def _name(self, sku: str) -> str:
        item = next((i for i in mock_data.inventory_items if i["sku"] == sku), None)
        return item["name"] if item else sku

    def _idle(self, site: _Site, kind: str) -> Optional[_Vehicle]:
        return next((v for v in site.vehicles if v.kind == kind and v.idle), None)

    def _assign_picks(self, site: _Site, out: List[dict]) -> None:
        """Send idle forklifts to the racks of docked outbound trucks, and AGVs to unload inbound ones."""
        for truck in site.trucks:
            if truck.phase not in ("docked", "loading", "unloading"):
                continue
            dock = next(d for d in site.docks if d["id"] == truck.dock_id)
            if truck.kind == "outbound":
                busy = {v.job["rack"] for v in site.vehicles if v.job and v.job.get("truck") == truck.id}
                for rack_id in truck.pending:
                    if rack_id in busy:
                        continue
                    v = self._idle(site, "forklift")
                    if v is None:
                        break
                    rack = site.racks[rack_id]
                    v.job = {"type": "pick", "truck": truck.id, "rack": rack_id, "stage": "to_rack"}
                    v.path = deque(self._pick_path(site, v, rack))
                    self._emit(out, site, "order.pick_started", "info", {
                        "order": truck.order_number, "customer": truck.label, "sku": rack["sku"],
                        "name": self._name(rack["sku"]), "vehicle": v.id})
            elif truck.job and not truck.started:
                v = self._idle(site, "agv")
                if v is None:
                    continue
                truck.started = True
                rack = site.racks.get(truck.job["rack"]) if truck.job["rack"] else None
                v.job = {"type": "unload", "truck": truck.id, "rack": truck.job["rack"], "stage": "to_rack"}
                # The AGV first goes to the truck at the dock, then carries the load away
                to_truck = (dock["x"], dock["z"] - 1.5)
                if rack:
                    v.path = deque([to_truck] + self._route_dock_to_rack(site, dock, rack))
                else:
                    # Backlog delivery: set it down in a receiving zone just inside the dock
                    v.path = deque([to_truck, (dock["x"], dock["z"] - 4.5)])

    def _pick_path(self, site: _Site, v: _Vehicle, rack: dict) -> List[Tuple[float, float]]:
        """Parking spot -> south lane -> rack aisle -> rack face (outbound picks start in the south)."""
        fx = rack["x"] + RACK_FACE
        return [(v.x, site.lane_in), (fx, site.lane_in), (fx, rack["z"])]

    def _move(self, site: _Site, dt: float, out: List[dict]) -> None:
        for v in site.vehicles:
            budget = v.speed * dt
            while budget > 1e-9 and v.path:
                tx, tz = v.path[0]
                dx, dz = tx - v.x, tz - v.z
                dist = math.hypot(dx, dz)
                if dist > 1e-9:
                    v.heading = round(math.atan2(dx, dz), 3)
                if dist <= budget:
                    v.x, v.z = tx, tz
                    budget -= dist
                    v.path.popleft()
                else:
                    v.x += dx / dist * budget
                    v.z += dz / dist * budget
                    budget = 0.0
            if not v.path and v.job:
                self._arrived(site, v, out)

    def _arrived(self, site: _Site, v: _Vehicle, out: List[dict]) -> None:
        job = v.job
        truck = next((t for t in site.trucks if t.id == job["truck"]), None)
        if job["type"] == "pick":
            if job["stage"] == "to_rack":
                rack = site.racks[job["rack"]]
                units = max(2, round(rack["reorder_point"] * 0.08))
                self._adjust(site, rack, -units, out)
                self._emit(out, site, "order.picked", "info", {
                    "order": truck.order_number if truck else None, "sku": rack["sku"],
                    "name": self._name(rack["sku"]), "qty": units})
                dock = next((d for d in site.docks if truck and d["id"] == truck.dock_id), site.outbound[0])
                v.path = deque(self._route_rack_to_dock(site, rack, dock))
                job["stage"] = "to_dock"
            else:
                if truck and job["rack"] in truck.pending:
                    truck.pending.remove(job["rack"])
                v.job = None
                v.path = deque(self._route_home(site, v))
        else:  # unload
            if job["stage"] == "to_rack":
                rack = site.racks.get(job["rack"]) if job["rack"] else None
                qty = truck.job["qty"] if truck and truck.job else 0
                if rack:
                    self._adjust(site, rack, qty, out)
                self._emit(out, site, "receipt.unloaded", "info", {
                    "sku": truck.job["sku"] if truck and truck.job else None,
                    "name": truck.job["name"] if truck and truck.job else None, "qty": qty})
                if truck:
                    truck.job = None
                v.job = None
                v.path = deque([(v.x, site.lane_in), (v.home[0], site.lane_in), v.home])

    def _adjust(self, site: _Site, rack: dict, amount: int, out: List[dict]) -> None:
        """Move a rack's live stock, clamped to +-40% of 3x its reorder point (the overlay band)."""
        band = int(0.4 * 3 * rack["reorder_point"])
        rack["delta"] = max(-band, min(band, rack["delta"] + amount))
        rack["qty_live"] = max(0, rack["base"] + rack["delta"])
        rack["status"] = rack_status(rack["qty_live"], rack["reorder_point"])
        site.changed.add(rack["id"])
        old, new = rack["last_status"], rack["status"]
        if new != old:  # edge-triggered: one event per crossing, never a stream of repeats
            name = self._name(rack["sku"])
            if new == "ok":
                self._emit(out, site, "stock.recovered", "info", {"sku": rack["sku"], "name": name, "qty": rack["qty_live"]})
            elif new == "critical":
                self._emit(out, site, "stock.critical", "alert", {"sku": rack["sku"], "name": name, "qty": rack["qty_live"]})
            elif old == "ok":
                self._emit(out, site, "stock.low", "warn", {"sku": rack["sku"], "name": name, "qty": rack["qty_live"]})
            rack["last_status"] = new

    def _advance_trucks(self, site: _Site, dt: float, out: List[dict]) -> None:
        for truck in list(site.trucks):
            if truck.phase == "arriving":
                truck.timer -= dt
                if truck.timer <= 0:
                    truck.phase = "docked"
                    self._emit(out, site, "truck.docked", "info", {"dock": truck.dock_id, "order": truck.order_number})
            elif truck.phase == "docked":
                truck.phase = "loading" if truck.kind == "outbound" else "unloading"
            elif truck.phase in ("loading", "unloading"):
                finished = (not truck.pending) if truck.kind == "outbound" else (truck.job is None)
                working = any(v.job and v.job.get("truck") == truck.id for v in site.vehicles)
                if finished and not working:
                    truck.phase, truck.timer = "departing", TRUCK_SLIDE_SECONDS
                    if truck.kind == "outbound":
                        self._emit(out, site, "order.shipped", "info", {"order": truck.order_number, "customer": truck.label})
                    self._emit(out, site, "truck.departed", "info", {"dock": truck.dock_id, "order": truck.order_number})
            elif truck.phase == "departing":
                truck.timer -= dt
                if truck.timer <= 0:
                    site.trucks.remove(truck)
                    site.dock_truck[truck.dock_id] = None

    # ------------------------------------------------------------------- shipments

    def _ratio(self, site: _Site, skus: Optional[set] = None, category: Optional[str] = None) -> Optional[float]:
        """Lowest stock/reorder-point ratio among a site's racks for given SKUs or a category."""
        ratios = [
            r["qty_live"] / max(r["reorder_point"], 1) for r in site.racks.values()
            if r["sku"] and (skus is None or r["sku"] in skus) and (category is None or self._category.get(r["sku"]) == category)
        ]
        return min(ratios) if ratios else None

    def _lowest_stock_site(self, skus: Optional[set] = None, category: Optional[str] = None) -> Optional[str]:
        best = [(self._ratio(site, skus, category), sid) for sid, site in self.sites.items()]
        best = [(r, sid) for r, sid in best if r is not None]
        return min(best)[1] if best else None

    def _launch_restocking(self) -> None:
        """Turn newly submitted restocking orders into shipments (one per supplier group)."""
        orders = mock_data.submitted_orders
        # The list can be cleared in place and refilled between two ticks (tests do), which a length
        # check alone would miss: also check that the last order we launched is still where we left it
        if self._order_cursor > len(orders) or (
            self._order_cursor and orders[self._order_cursor - 1] is not self._last_order
        ):
            self._order_cursor = 0
        launched = 0
        while self._order_cursor < len(orders) and launched < 4 and self._restock_pool:
            order = orders[self._order_cursor]
            index = self._order_cursor
            self._order_cursor += 1
            self._last_order = order
            groups: Dict[str, List[dict]] = {}
            for line in order["lines"]:
                groups.setdefault(line["supplier_name"], []).append(line)
            names = list(groups)
            while len(names) > 4:  # at most 4 shipments per order: extra suppliers join the last group
                extra = names.pop()
                groups[names[-1]].extend(groups.pop(extra))
            high_priority = {b["item_sku"] for b in mock_data.backlog_items if b.get("priority") == "high"}
            for supplier in names:
                lines = groups[supplier]
                skus = {line["sku"] for line in lines}
                days = max(line["lead_time_days"] for line in lines)
                urgency = "high" if days <= 7 else "normal" if days <= 14 else "low"
                if skus & high_priority:  # a high-priority shortage bumps urgency one level
                    urgency = {"low": "normal", "normal": "high", "high": "high"}[urgency]
                dest = self._lowest_stock_site(skus=skus)
                if dest is None:
                    # None of the SKUs are stocked anywhere: the site with most backordered orders
                    counts = {m["name"]: 0 for m in SITES}
                    for o in mock_data.orders:
                        if o.get("status") == "Backordered" and o.get("warehouse") in counts:
                            counts[o["warehouse"]] += 1
                    ranked = sorted(SITES, key=lambda m: (-counts[m["name"]], m["id"]))
                    top = [m for m in ranked if counts[m["name"]] == counts[ranked[0]["name"]]]
                    dest = top[index % len(top)]["id"]  # ties rotate with the order number
                origin = self._restock_pool[zlib.crc32(supplier.encode()) % len(self._restock_pool)]
                self._request(origin, self.meta[dest], urgency, days, "restocking", {
                    "skus": [{"sku": l["sku"], "name": l["name"]} for l in lines][:3],
                    "units": sum(l["quantity"] for l in lines), "order_id": order["id"], "supplier": supplier,
                    "label": supplier,
                })
                launched += 1

    def _ship_pallet(self, factory: dict, category: str, out: List[dict]) -> None:
        """A finished pallet leaves a factory for the warehouse that needs that category most."""
        if len(self.book.active) + len(self.book.queue) >= shp.MAX_ACTIVE:
            return  # the pallet waits on the dock: dropping the shipment keeps everything bounded
        dest = self._lowest_stock_site(category=category) or "sf"
        site = self.sites[dest]
        critical = any(
            r["status"] == "critical" and self._category.get(r["sku"]) == category
            for r in site.racks.values() if r["sku"]
        )
        skus = [{"sku": r["sku"], "name": self._name(r["sku"])} for r in site.racks.values()
                if r["sku"] and self._category.get(r["sku"]) == category][:3]
        lot = factory_sim.LOT_SIZE.get(category, 10)
        self._request(factory, self.meta[dest], "high" if critical else "normal", None, "production", {
            "category": category, "skus": skus, "units": factory_sim.PALLET_LOTS * lot, "pallets": 1, "label": category})

    def _request(self, src: dict, dst: dict, urgency: str, days: Optional[float], source: str, cargo: dict) -> None:
        # The mode is chosen with the caps of the whole city campus (see _city_caps); the shipment
        # still leaves from `src` itself, and only a site with its own pad loads at one.
        # Intra-city legs are not special-cased: no factory shares a city with a warehouse, and
        # a zero-length leg would still be a valid truck trip (duration clamps to MIN_DURATION).
        city_caps = self._city_caps.get(src.get("city"))
        mode = shp.pick_mode({**src, "caps": city_caps} if city_caps else src, dst, urgency)
        route = shp.route_for(src, dst, mode)
        real_days = days if days is not None else shp.natural_days(mode, src, dst, route)
        self.book.request({
            "mode": mode, "from_site": src["id"], "to_site": dst["id"], "source": source, "status": "loading",
            "duration": round(shp.duration_for(real_days), 1), "route": route, "urgency": urgency,
            "real_days": real_days, "depart": 0.0, "progress": 0.0,
            "cargo": {"category": None, "skus": [], "units": 0, "pallets": 1, "order_id": None, "supplier": None, "label": "", **cargo},
        })

    def _shipments(self, out: List[dict]) -> None:
        self._launch_restocking()
        for s in self.book.start_queued(self.t):
            kind = "shipment.loading" if s["status"] == "loading" else "shipment.departed"
            self._emit(out, s["from_site"], kind, "info", self._shipment_params(s))
        arrived, departed = self.book.advance(self.t)
        for s in departed:  # finished loading at the berth/apron and left
            self._emit(out, s["from_site"], "shipment.departed", "info", self._shipment_params(s))
        for s in arrived:
            self._emit(out, s["to_site"], "shipment.arrived", "info", self._shipment_params(s))
            self._deliver(s)

    @staticmethod
    def _shipment_params(s: dict) -> dict:
        # `restock` is the RST order id; `order` is reserved for real order numbers
        return {"shipment": s["id"], "mode": s["mode"], "from": s["from_site"], "to": s["to_site"],
                "label": s["cargo"]["label"], "restock": s["cargo"]["order_id"]}

    def _deliver(self, s: dict) -> None:
        """Arrived goods feed the destination's stock overlay through its next inbound trucks."""
        site = self.sites.get(s["to_site"])
        if site is None:
            return
        cargo = s["cargo"]
        stocked = [k for k in cargo["skus"] if k["sku"] in site.rack_by_sku]
        if cargo["category"] and not stocked:
            stocked = [{"sku": r["sku"], "name": self._name(r["sku"])} for r in site.racks.values()
                       if r["sku"] and self._category.get(r["sku"]) == cargo["category"]][:1]
        for k in stocked[:2]:
            rack = site.rack_by_sku[k["sku"]]
            site.pending_inbound.append({"sku": k["sku"], "name": k["name"], "qty": max(int(rack["reorder_point"] * 1.5), 1)})
        if not stocked and cargo["skus"]:  # not stocked here: still received, with no rack to fill
            k = cargo["skus"][0]
            site.pending_inbound.append({"sku": k["sku"], "name": k["name"], "qty": cargo["units"]})

    def factory_snapshot(self, fid: str, base_kpis: dict) -> dict:
        """Snapshot of a demo factory: its floor plan and the state of its cells."""
        factory = self.factory_sims[fid]
        return {
            **factory.meta, "layout": factory.layout, "factory": factory.block(),
            "kpis": {**base_kpis, "low_stock_count": 0, "utilisation_pct": 0.0, "trucks_docked": 0},
            "vehicles": [], "trucks": [],
        }

    def shipments_snapshot(self) -> List[dict]:
        listing = self.book.listing()
        return listing["active"] + listing["recent"]

    # ------------------------------------------------------------------- read side

    def state_frame(self) -> dict:
        """Compact per-tick frame: vehicle poses, truck phases and racks whose stock changed."""
        sites = {}
        for sid, site in self.sites.items():
            sites[sid] = {
                "v": [[v.id, round(v.x, 2), round(v.z, 2), v.heading] for v in site.vehicles],
                "k": [[t.id, t.dock_id, t.phase] for t in site.trucks],
                "r": [[rid, site.racks[rid]["qty_live"], site.racks[rid]["status"]] for rid in sorted(site.changed)],
            }
            site.changed.clear()
        frame = {"seq": self.seq, "t": self.sim_time, "sites": sites, **self.book.frame()}
        frame["fac"] = {fid: f.frame() for fid, f in self.factory_sims.items()}
        return frame

    def kpis(self, site: _Site, base: dict) -> dict:
        sku_racks = [r for r in site.racks.values() if r["sku"]]
        capacity = sum(r["reorder_point"] * 4 for r in sku_racks)
        held = sum(min(r["qty_live"], r["reorder_point"] * 4) for r in sku_racks)
        return {
            **base,
            "low_stock_count": sum(1 for r in sku_racks if r["status"] != "ok"),
            "utilisation_pct": round(100 * held / capacity, 1) if capacity else 0.0,
            "trucks_docked": sum(1 for t in site.trucks if t.phase in ("docked", "loading", "unloading")),
        }

    def site_snapshot(self, site: _Site, base_kpis: dict) -> dict:
        racks = [
            {k: r[k] for k in ("id", "sku", "kind", "x", "z", "level", "qty_live", "reorder_point", "status")}
            for r in site.racks.values()
        ]
        layout = {"kind": "warehouse", "aisles": len({r["x"] for r in racks}), "bays": 4, "racks": racks, "docks": site.docks}
        return {
            **site.meta,
            "layout": layout,
            "kpis": self.kpis(site, base_kpis),
            "vehicles": [{"id": v.id, "kind": v.kind, "x": round(v.x, 2), "z": round(v.z, 2),
                          "heading": v.heading, "task": v.job["type"] if v.job else None} for v in site.vehicles],
            "trucks": [{"id": t.id, "dock_id": t.dock_id, "phase": t.phase, "kind": t.kind,
                        "label": t.label, "order_number": t.order_number} for t in site.trucks],
        }
