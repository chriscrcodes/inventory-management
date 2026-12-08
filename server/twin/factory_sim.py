"""Live simulation of a (demo) factory floor.

Pure logic, driven by `step(t, dt, emit, ship_pallet)`: no I/O, no wall clock. Randomness comes
from per-cell generators seeded from the simulation seed and the cell id, so a run is
reproducible whatever order the factories are stepped in.

The model, in short:
- Work moves in LOTS. Each production line is a chain of cells with small buffers between
  them (capacity 4). A cell starts a lot when its input buffer has one (the first cell draws
  on the line's material), works for its cycle time, and hands the lot on, or holds it when
  the next buffer is full (BLOCKED). A cell with nothing to start is STARVED.
- Inspection and test cells scrap a small share of lots.
- Cells fail at random (time to failure counts down only while running). A technician walks
  over, repairs for 20-40 s, and the cell recovers; after 150 s it recovers regardless, so no
  state can stick forever.
- Every 40 lots a line spends 10 s on a changeover.
- Good lots from the production lines fill a finished-goods buffer per category. The packing
  line takes lots from it; every 12 lots on staging make a pallet, which launches a shipment.
- OEE = availability x performance x quality from decayed accumulators (tau = 120 s), so
  memory stays O(1).
"""
import heapq
import math
import random
import zlib
from collections import deque
from typing import Callable, Deque, Dict, List, Optional, Tuple

from .enterprise import CLASSES

# Cell state codes, shared with the client: 0 running, 1 idle, 2 starved, 3 blocked, 4 down, 5 changeover
RUNNING, IDLE, STARVED, BLOCKED, DOWN, CHANGEOVER = range(6)

BUFFER_CAP = 4
FG_CAP = 36  # finished-goods lots per category (3 pallets), then the sink blocks
PALLET_LOTS = 12
CHANGEOVER_EVERY = 40
CHANGEOVER_SECONDS = 10.0
MATERIAL_REFILL = 12
MATERIAL_LOW = 2
REPAIR_RANGE = (20.0, 40.0)
AUTO_RECOVER = 150.0
STARVED_ALERT = 20.0
# The class table gives realistic-looking relative reliability; scaled so a whole factory has about
# one breakdown a minute, which two technicians can keep up with (shorter and every line stalls).
MTBF_SCALE = 4.0
OEE_TAU = 120.0
OEE_LOW, OEE_OK = 0.55, 0.60
WALK_SPEED = {"operator": 1.2, "packer": 1.2, "technician": 1.6, "agv": 1.6}
LOT_SIZE = {"Circuit Boards": 25, "Sensors": 12, "Actuators": 10, "Controllers": 16, "Power Supplies": 8}

Emit = Callable[[str, str, dict], None]


class _Cell:
    def __init__(self, record: dict, line_id: str, seed: int):
        spec = CLASSES[record["cls"]]
        self.id, self.cls, self.line_id, self.order = record["id"], record["cls"], line_id, record["order"]
        self.static = bool(spec.get("static"))
        self.ct, self.mtbf, self.scrap = float(spec["ct"]), float(spec["mtbf"]) * MTBF_SCALE, float(spec["scrap"])
        self.rng = random.Random(seed * 10007 + zlib.crc32(record["id"].encode()))
        self.state, self.since, self.reason = IDLE, 0.0, None
        self.lot: Optional[str] = None  # the category of the lot being worked or held
        self.checked = False  # the finished lot has been counted and inspected (once, even if it is then held)
        self.progress = 0.0
        self.speed = 1.0
        self.down_for = 0.0
        self.repair_left: Optional[float] = None
        self.ttf = self.rng.expovariate(1.0 / self.mtbf) if self.mtbf else math.inf
        self.walk_node = f"{record['id']}#walk"


class _Line:
    def __init__(self, record: dict, area_category: Optional[str], cells: List[_Cell]):
        self.id, self.name, self.category = record["id"], record["name"], area_category
        self.cells = [c for c in sorted(cells, key=lambda c: c.order) if not c.static]
        self.buffers: List[Deque[str]] = [deque() for _ in range(max(len(self.cells) - 1, 0))]
        self.material = MATERIAL_REFILL
        self.refill_inflight = False
        self.lots_since_change = 0
        self.change_left = 0.0
        self.is_pack = self.id.endswith("/pack/pack1")
        bottleneck = max(self.cells, key=lambda c: c.ct) if self.cells else None
        self.bottleneck = bottleneck
        self.acc = {"planned": 0.0, "run": 0.0, "lots": 0.0, "good": 0.0, "scrap": 0.0}
        self.good_total = self.scrap_total = 0
        self.kpi = {"oee": 0.0, "a": 0.0, "p": 0.0, "q": 0.0, "uph": 0.0}
        self.flags: set = set()
        self.starved_for = self.blocked_for = 0.0


class _Walker:
    def __init__(self, wid: str, kind: str, node: str, pos: List[float]):
        self.id, self.kind, self.home = wid, kind, node
        self.node = node
        self.x, self.z = pos
        self.heading = 0.0
        self.path: Deque[str] = deque()
        self.dwell = 0.0
        self.job: Optional[dict] = None
        self.patrol: List[str] = []
        self.patrol_i = 0
        self.speed = WALK_SPEED[kind]

    @property
    def idle(self) -> bool:
        return self.job is None and not self.path


class _Factory:
    """The live state of one factory floor."""

    def __init__(self, meta: dict, layout: dict, seed: int):
        self.meta, self.layout = meta, layout
        self.rng = random.Random(seed * 1000 + zlib.crc32(meta["id"].encode()) % 1000)
        cells_by_line: Dict[str, List[_Cell]] = {}
        for rec in layout["cells"]:
            cells_by_line.setdefault(rec["line_id"], []).append(_Cell(rec, rec["line_id"], seed))
        area_cat = {a["id"]: a["category"] for a in layout["areas"]}
        self.all_cells: Dict[str, _Cell] = {c.id: c for cs in cells_by_line.values() for c in cs}
        self.lines: Dict[str, _Line] = {}
        for rec in layout["lines"]:
            cells = cells_by_line[rec["id"]]
            if any(not c.static for c in cells):
                self.lines[rec["id"]] = _Line(rec, area_cat.get(rec["area_id"]), cells)
        self.fg: Dict[str, int] = {}
        self.pallet_lots: Dict[str, int] = {}
        self.pallets_shipped = 0
        self.changed: set = set()
        self.frames = 0

        nodes, edges = layout["graph"]["nodes"], layout["graph"]["edges"]
        self.nodes = {k: tuple(v) for k, v in nodes.items()}
        self.adj: Dict[str, List[str]] = {k: [] for k in nodes}
        for a, b in edges:
            self.adj[a].append(b)
            self.adj[b].append(a)
        self._paths: Dict[Tuple[str, str], List[str]] = {}

        self.walkers: List[_Walker] = []
        bench = next((c for c in self.all_cells.values() if c.cls == "maintenance_bench"), None)
        charger = next((c for c in self.all_cells.values() if c.cls == "agv_charger"), None)
        self.reels = next((c for c in self.all_cells.values() if c.cls == "reel_rack"), None)
        bench_node = bench.walk_node if bench else next(iter(nodes))
        charger_node = charger.walk_node if charger else bench_node
        for n, line in enumerate(self.lines.values()):
            kind = "packer" if line.is_pack else "operator"
            w = self._walker(f"{meta['id']}-{'pk' if line.is_pack else 'op'}{n + 1}", kind, line.cells[0].walk_node)
            w.patrol = [c.walk_node for c in line.cells]
            w.dwell = self.rng.uniform(1.0, 3.0)
            self.walkers.append(w)
        for n in range(2):
            self.walkers.append(self._walker(f"{meta['id']}-tech{n + 1}", "technician", bench_node))
            self.walkers.append(self._walker(f"{meta['id']}-agv{n + 1}", "agv", charger_node))
        self.repair_queue: List[str] = []
        self.refills: List[str] = []  # lines waiting for an AGV to bring material

    # --------------------------------------------------------------------- helpers

    def _walker(self, wid: str, kind: str, node: str) -> _Walker:
        return _Walker(wid, kind, node, list(self.nodes[node]))

    def path(self, a: str, b: str) -> List[str]:
        """Shortest node path on the walkway graph (Dijkstra, cached)."""
        if (a, b) in self._paths:
            return self._paths[(a, b)]
        dist, prev, heap = {a: 0.0}, {}, [(0.0, a)]
        while heap:
            d, u = heapq.heappop(heap)
            if u == b:
                break
            if d > dist.get(u, math.inf):
                continue
            for v in self.adj[u]:
                nd = d + math.dist(self.nodes[u], self.nodes[v])
                if nd < dist.get(v, math.inf):
                    dist[v], prev[v] = nd, u
                    heapq.heappush(heap, (nd, v))
        out, cur = [b], b
        while cur != a:
            cur = prev[cur]
            out.append(cur)
        out.reverse()
        self._paths[(a, b)] = out
        return out

    def _set(self, cell: _Cell, state: int, t: float, reason: Optional[str] = None) -> None:
        if cell.state != state or cell.reason != reason:
            cell.state, cell.since, cell.reason = state, round(t, 1), reason
            self.changed.add(cell.id)

    # ------------------------------------------------------------------------ step

    def step(self, t: float, dt: float, emit: Emit, ship_pallet: Callable[[str], None]) -> None:
        for line in self.lines.values():
            self._step_line(line, t, dt, emit, ship_pallet)
        self._dispatch_technicians(emit)
        for w in self.walkers:
            self._step_walker(w, t, dt, emit)
        for line in self.lines.values():
            self._update_oee(line, t, dt, emit)

    def _step_line(self, line: _Line, t: float, dt: float, emit: Emit, ship_pallet) -> None:
        if line.change_left > 0:
            line.change_left -= dt
            for c in line.cells:
                if c.state != DOWN:
                    self._set(c, CHANGEOVER, t)
            if line.change_left > 0:
                return
        # Downstream cells first, so a buffer freed this tick can be used this tick
        for i in range(len(line.cells) - 1, -1, -1):
            self._step_cell(line, i, line.cells[i], t, dt, emit, ship_pallet)
        head, sink = line.cells[0], line.cells[-1]
        line.starved_for = line.starved_for + dt if head.state == STARVED else 0.0
        line.blocked_for = line.blocked_for + dt if sink.state == BLOCKED else 0.0
        for flag, active, kind in (("starved", line.starved_for > STARVED_ALERT, "line.starved"),
                                   ("blocked", line.blocked_for > STARVED_ALERT, "line.blocked")):
            if active and flag not in line.flags:
                line.flags.add(flag)
                emit(kind, "warn", {"node": line.id})
            elif not active and flag in line.flags and (line.starved_for == 0.0 if flag == "starved" else line.blocked_for == 0.0):
                line.flags.discard(flag)

    def _step_cell(self, line: _Line, i: int, c: _Cell, t: float, dt: float, emit: Emit, ship_pallet) -> None:
        if c.state == DOWN:
            c.down_for += dt
            if c.repair_left is not None:
                c.repair_left -= dt
                if c.repair_left <= 0:
                    self._recover(c, t, emit)
            elif c.down_for >= AUTO_RECOVER:
                self._recover(c, t, emit)
            return
        if c.lot is None:  # try to start a lot
            if i == 0:
                if line.is_pack:
                    cat = max(self.fg, key=self.fg.get) if any(self.fg.values()) else None
                    if cat:
                        self.fg[cat] -= 1
                        c.lot = cat
                elif line.material > 0:
                    line.material -= 1
                    line.lots_since_change += 1
                    c.lot = line.category
                    if line.material <= MATERIAL_LOW and not line.refill_inflight:
                        self._request_refill(line)
            elif line.buffers[i - 1]:
                c.lot = line.buffers[i - 1].popleft()
            if c.lot is None:
                self._set(c, STARVED, t, "material" if i == 0 and not line.is_pack else None)
                return
            c.progress, c.speed = 0.0, c.rng.uniform(0.85, 1.0)
            if i == 0 and line.lots_since_change >= CHANGEOVER_EVERY and not line.is_pack:
                line.lots_since_change, line.change_left = 0, CHANGEOVER_SECONDS
                emit("line.changeover", "info", {"node": line.id})
        if c.progress < c.ct:  # working
            self._set(c, RUNNING, t)
            c.progress += dt * c.speed
            c.ttf -= dt
            if c.ttf <= 0:
                self._fail(c, t, emit)
                return
        if c.progress >= c.ct:  # finished: pass the lot on, or hold it
            if not c.checked:  # count and inspect once, even if the lot is then held by a full buffer
                c.checked = True
                if c is line.bottleneck:
                    line.acc["lots"] += 1
                if c.scrap and c.rng.random() < c.scrap:
                    line.acc["scrap"] += 1
                    line.scrap_total += 1
                    c.lot, c.checked = None, False
                    return
            if i == len(line.cells) - 1:
                if line.is_pack:
                    n = self.pallet_lots.get(c.lot, 0) + 1
                    self.pallet_lots[c.lot] = n
                    if n >= PALLET_LOTS:
                        self.pallet_lots[c.lot] = 0
                        self.pallets_shipped += 1
                        emit("production.pallet_ready", "info", {"node": line.id, "category": c.lot})
                        ship_pallet(c.lot)
                    self._passed(line, c)
                elif self.fg.get(c.lot, 0) < FG_CAP:
                    self.fg[c.lot] = self.fg.get(c.lot, 0) + 1
                    self._passed(line, c)
                else:
                    self._set(c, BLOCKED, t)
            elif len(line.buffers[i]) < BUFFER_CAP:
                line.buffers[i].append(c.lot)
                c.lot, c.checked = None, False
            else:
                self._set(c, BLOCKED, t)

    @staticmethod
    def _passed(line: _Line, c: _Cell) -> None:
        line.acc["good"] += 1
        line.good_total += 1
        c.lot, c.checked = None, False

    def _fail(self, c: _Cell, t: float, emit: Emit) -> None:
        c.down_for, c.repair_left = 0.0, None
        self._set(c, DOWN, t, "waiting_for_technician")
        self.repair_queue.append(c.id)
        emit("cell.down", "alert", {"node": c.id, "line": c.line_id})

    def _recover(self, c: _Cell, t: float, emit: Emit) -> None:
        c.down_for, c.repair_left = 0.0, None
        c.ttf = c.rng.expovariate(1.0 / c.mtbf)
        self._set(c, STARVED if c.lot is None else RUNNING, t)
        if c.id in self.repair_queue:
            self.repair_queue.remove(c.id)
        for w in self.walkers:  # release any technician still on the way or at the cell
            if w.job and w.job.get("cell") == c.id:
                w.job = None
                w.path = deque(self.path(w.node, w.home))
        emit("cell.recovered", "info", {"node": c.id, "line": c.line_id})

    def _request_refill(self, line: _Line) -> None:
        line.refill_inflight = True
        self.refills.append(line.id)

    # --------------------------------------------------------------------- people

    def _dispatch_technicians(self, emit: Emit) -> None:
        for cid in list(self.repair_queue):
            c = self.all_cells[cid]
            if c.repair_left is not None or any(w.job and w.job.get("cell") == cid for w in self.walkers):
                continue
            free = [w for w in self.walkers if w.kind == "technician" and w.idle]
            if not free:
                return
            tech = min(free, key=lambda w: len(self.path(w.node, c.walk_node)))
            tech.job = {"type": "repair", "cell": cid}
            tech.path = deque(self.path(tech.node, c.walk_node)[1:])
            if not tech.path:
                self._begin_repair(tech, c, emit)

    def _begin_repair(self, tech: _Walker, c: _Cell, emit: Emit) -> None:
        c.repair_left = c.rng.uniform(*REPAIR_RANGE)
        c.reason = "repair"
        self.changed.add(c.id)
        emit("cell.repair_started", "info", {"node": c.id})

    def _step_walker(self, w: _Walker, t: float, dt: float, emit: Emit) -> None:
        if w.dwell > 0:
            w.dwell -= dt
            return
        budget = w.speed * dt
        while budget > 1e-9 and w.path:
            tx, tz = self.nodes[w.path[0]]
            dx, dz = tx - w.x, tz - w.z
            dist = math.hypot(dx, dz)
            if dist > 1e-9:
                w.heading = round(math.atan2(dx, dz), 3)
            if dist <= budget:
                w.x, w.z = tx, tz
                budget -= dist
                w.node = w.path.popleft()
            else:
                w.x += dx / dist * budget
                w.z += dz / dist * budget
                budget = 0.0
        if w.path:
            return
        if w.job:
            self._arrived(w, t, emit)
        elif w.patrol:  # operators and the packer walk their line aisle
            w.patrol_i = (w.patrol_i + 1) % len(w.patrol)
            w.path = deque(self.path(w.node, w.patrol[w.patrol_i])[1:])
            w.dwell = self.rng.uniform(3.0, 6.0)
        elif w.node != w.home:
            w.path = deque(self.path(w.node, w.home)[1:])
        elif w.kind == "agv" and self.refills:
            self._start_refill(w)

    def _start_refill(self, w: _Walker) -> None:
        line_id = self.refills.pop(0)
        line = self.lines[line_id]
        stop = self.reels.walk_node if self.reels else line.cells[0].walk_node
        w.job = {"type": "refill", "line": line_id, "stage": "to_store"}
        w.path = deque(self.path(w.node, stop)[1:])

    def _arrived(self, w: _Walker, t: float, emit: Emit) -> None:
        job = w.job
        if job["type"] == "repair":
            c = self.all_cells[job["cell"]]
            if c.state == DOWN and c.repair_left is None:
                self._begin_repair(w, c, emit)
            elif c.state != DOWN:  # recovered by itself meanwhile
                w.job = None
            return  # stays at the cell until _recover releases it
        if job["type"] == "refill":
            line = self.lines[job["line"]]
            if job["stage"] == "to_store":
                job["stage"] = "to_line"
                w.path = deque(self.path(w.node, line.cells[0].walk_node)[1:])
                w.dwell = 1.5
                if not w.path:
                    self._arrived(w, t, emit)
            else:
                line.material += MATERIAL_REFILL
                line.refill_inflight = False
                w.job = None
                w.path = deque(self.path(w.node, w.home)[1:])

    # ------------------------------------------------------------------------ OEE

    def _update_oee(self, line: _Line, t: float, dt: float, emit: Emit) -> None:
        decay = math.exp(-dt / OEE_TAU)
        acc, b = line.acc, line.bottleneck
        for k in acc:
            acc[k] *= decay
        if b.state != IDLE:
            acc["planned"] += dt
        if b.state == RUNNING:
            acc["run"] += dt
        if int(t * 4) % 4:  # recompute once per simulated second
            return
        a = acc["run"] / acc["planned"] if acc["planned"] > 1e-6 else 0.0
        p = min(1.0, b.ct * acc["lots"] / acc["run"]) if acc["run"] > 1e-6 else 0.0
        total = acc["good"] + acc["scrap"]
        q = acc["good"] / total if total > 1e-6 else 1.0
        window = OEE_TAU * (1 - math.exp(-max(t, 1.0) / OEE_TAU))  # unbiased while the memory fills
        lot = LOT_SIZE.get(line.category, 10)
        line.kpi = {
            "oee": round(max(0.0, min(1.0, a * p * q)), 3), "a": round(min(1.0, a), 3), "p": round(p, 3),
            "q": round(min(1.0, q), 3), "uph": round(acc["good"] * lot / window * 3600, 1),
        }
        if t > 60:  # hysteresis so a line hovering at the threshold does not spam events
            if line.kpi["oee"] < OEE_LOW and "oee" not in line.flags:
                line.flags.add("oee")
                emit("line.oee_low", "warn", {"node": line.id, "oee": line.kpi["oee"]})
            elif line.kpi["oee"] >= OEE_OK and "oee" in line.flags:
                line.flags.discard("oee")
                emit("line.oee_recovered", "info", {"node": line.id, "oee": line.kpi["oee"]})

    # ------------------------------------------------------------------ read side

    def frame(self) -> dict:
        """Compact per-tick data: people, changed cells, and (once a second) line KPIs."""
        self.frames += 1
        out = {
            "v": [[w.id, round(w.x, 2), round(w.z, 2), w.heading] for w in self.walkers],
            "c": [[cid, self.all_cells[cid].state] for cid in sorted(self.changed)],
        }
        if self.frames % 4 == 1:
            out["l"] = [[lid, l.kpi["oee"], l.kpi["a"], l.kpi["p"], l.kpi["q"], l.kpi["uph"]] for lid, l in self.lines.items()]
        self.changed.clear()
        return out

    def block(self) -> dict:
        """The `factory` block of a snapshot."""
        cells = {cid: {"state": c.state, "since": c.since, "reason": c.reason} for cid, c in self.all_cells.items()}
        lines = {
            lid: {**l.kpi, "good": l.good_total, "scrap": l.scrap_total} for lid, l in self.lines.items()
        }
        kpis = [l.kpi["oee"] for l in self.lines.values()]
        return {
            "cells": cells,
            "lines": lines,
            "workers": [
                {"id": w.id, "kind": w.kind, "x": round(w.x, 2), "z": round(w.z, 2), "heading": w.heading,
                 "task": w.job["type"] if w.job else None}
                for w in self.walkers
            ],
            "kpis": {
                "lines_running": sum(1 for l in self.lines.values() if any(c.state == RUNNING for c in l.cells)),
                "avg_oee": round(sum(kpis) / len(kpis), 3) if kpis else 0.0,
                "down_cells": sum(1 for c in self.all_cells.values() if c.state == DOWN),
                "running_cells": sum(1 for c in self.all_cells.values() if c.state == RUNNING),
                "pallets_shipped": self.pallets_shipped,
            },
        }
