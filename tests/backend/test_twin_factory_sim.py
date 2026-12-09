"""
Tests for the live factory simulation: cell states, failures and repairs, OEE, people, output.
"""
import copy

import pytest

import mock_data
from twin import factory_sim as fs
from twin.enterprise import load_enterprise
from twin.hierarchy import build_hierarchy
from twin.simulator import TwinSimulator
from twin.stream import _Subscriber

FACTORY_IDS = tuple(f.id for f in load_enterprise().factories)  # the 3 originals, then the 4 added plants


@pytest.fixture(scope="module")
def history():
    """A 40-minute run from a cold start (no pre-roll), recording events and sampling invariants."""
    sim = TwinSimulator(seed=42, warmup=0.0)
    events, samples = [], []
    for step in range(9600):
        got, frame = sim.step(0.25)
        events.extend(got)
        if step % 40 == 0:
            samples.append({fid: sim.factory_sims[fid].block() for fid in FACTORY_IDS} | {"_t": sim.t})
    return sim, events, samples


def _factory_events(events, *types):
    return [e for e in events if e["type"] in types and e["site"] in FACTORY_IDS]


class TestInvariants:
    def test_cell_states_are_valid_and_statics_stay_idle(self, history):
        sim, _, samples = history
        static = {c.id for f in sim.factory_sims.values() for c in f.all_cells.values() if c.static}
        for sample in samples:
            for fid in FACTORY_IDS:
                for cid, cell in sample[fid]["cells"].items():
                    assert cell["state"] in range(6)
                    if cid in static:
                        assert cell["state"] == fs.IDLE

    def test_buffers_and_finished_goods_are_bounded(self, history):
        sim, _, _ = history
        for f in sim.factory_sims.values():
            assert all(v <= fs.FG_CAP for v in f.fg.values())
            for line in f.lines.values():
                assert all(len(b) <= fs.BUFFER_CAP for b in line.buffers)

    def test_oee_parts_are_fractions_and_multiply(self, history):
        _, _, samples = history
        for sample in samples:
            for fid in FACTORY_IDS:
                for kpi in sample[fid]["lines"].values():
                    for key in ("oee", "a", "p", "q"):
                        assert 0.0 <= kpi[key] <= 1.0, kpi
                    assert abs(kpi["oee"] - kpi["a"] * kpi["p"] * kpi["q"]) < 0.003
                    assert kpi["uph"] >= 0

    def test_lines_actually_produce_and_report_oee(self, history):
        sim, _, _ = history
        for f in sim.factory_sims.values():
            assert any(l.good_total > 0 for l in f.lines.values())
            assert any(l.kpi["oee"] > 0.3 for l in f.lines.values())

    def test_people_stay_on_the_floor_and_are_capped(self, history):
        sim, _, samples = history
        for f in sim.factory_sims.values():
            assert len(f.walkers) <= 12
        for sample in samples:
            for fid in FACTORY_IDS:
                for w in sample[fid]["workers"]:
                    assert abs(w["x"]) <= 32 and abs(w["z"]) <= 22, w

    def test_people_include_every_role(self, history):
        sim, _, _ = history
        for f in sim.factory_sims.values():
            assert {w.kind for w in f.walkers} == {"operator", "packer", "technician", "agv"}

    def test_people_move(self, history):
        sim, _, samples = history
        for fid in FACTORY_IDS:
            seen = {}
            for sample in samples:
                for w in sample[fid]["workers"]:
                    seen.setdefault(w["id"], set()).add((round(w["x"]), round(w["z"])))
            moving = [wid for wid, pos in seen.items() if len(pos) > 1]
            assert len(moving) >= len(seen) - 2  # at most a couple stay parked (idle technicians)


class TestFailuresAndRepairs:
    def test_failures_happen(self, history):
        _, events, _ = history
        assert len(_factory_events(events, "cell.down")) >= 20

    def test_a_down_cell_always_had_a_down_event(self, history):
        sim, events, samples = history
        downed = {e["params"]["node"] for e in _factory_events(events, "cell.down")}
        for sample in samples:
            for fid in FACTORY_IDS:
                for cid, cell in sample[fid]["cells"].items():
                    if cell["state"] == fs.DOWN:
                        assert cid in downed

    def test_every_repair_follows_a_failure_and_ends_in_recovery(self, history):
        _, events, _ = history
        down_at = {}
        for e in _factory_events(events, "cell.down", "cell.repair_started", "cell.recovered"):
            node = e["params"]["node"]
            if e["type"] == "cell.down":
                assert node not in down_at, "failed again before recovering"
                down_at[node] = e["seq"]
            elif e["type"] == "cell.repair_started":
                assert node in down_at
            else:
                assert node in down_at
                del down_at[node]
        assert len(down_at) <= 6  # only failures right at the end of the run are still open

    def test_no_cell_stays_down_beyond_the_auto_recovery_limit(self, history):
        sim, _, _ = history
        for f in sim.factory_sims.values():
            for c in f.all_cells.values():
                assert c.down_for <= fs.AUTO_RECOVER + 0.5

    def test_technicians_do_get_dispatched(self, history):
        _, events, _ = history
        assert len(_factory_events(events, "cell.repair_started")) >= 10

    def test_repair_queue_stays_small(self, history):
        sim, _, _ = history
        for f in sim.factory_sims.values():
            assert len(f.repair_queue) <= 6


class TestOutput:
    def test_pallets_launch_shipments_from_the_right_factory(self, history):
        sim, events, _ = history
        ready = _factory_events(events, "production.pallet_ready")
        assert ready
        made = {f.id: set(f.categories) for f in load_enterprise().factories}
        for e in ready:
            assert e["params"]["category"] in made[e["site"]]
        departed = [e for e in events if e["type"] == "shipment.departed" and e["params"]["from"] in FACTORY_IDS]
        # Pallets are held back at the shipment cap (24 active + queued), which binds more now that a ship or
        # plane loads for 60 s and a trip lasts 75-480 s. With 7 plants (was 3) the cap binds harder
        # (measured 55% left over 40 minutes): at least a third still left their factory
        assert len(departed) >= len(ready) // 3

    def test_pallets_shipped_counter_matches_events(self, history):
        sim, events, _ = history
        for fid in FACTORY_IDS:
            events_for = [e for e in events if e["type"] == "production.pallet_ready" and e["site"] == fid]
            assert sim.factory_sims[fid].pallets_shipped == len(events_for)

    def test_line_changeovers_happen(self, history):
        _, events, _ = history
        assert _factory_events(events, "line.changeover")

    def test_oee_alerts_are_edge_triggered(self, history):
        _, events, _ = history
        last = {}
        for e in _factory_events(events, "line.oee_low", "line.oee_recovered"):
            node = e["params"]["node"]
            assert last.get(node) != e["type"], f"repeated {e['type']} for {node}"
            last[node] = e["type"]

    def test_factory_events_reference_real_hierarchy_nodes(self, history):
        _, events, _ = history
        ids = {n["id"] for n in build_hierarchy(mock_data.inventory_items)["nodes"]}
        for e in _factory_events(events, "cell.down", "cell.repair_started", "cell.recovered", "line.changeover",
                                 "line.starved", "line.blocked", "line.oee_low", "line.oee_recovered", "production.pallet_ready"):
            assert e["params"]["node"] in ids, e
            assert e["params"]["node"].startswith(e["site"] + "/")


class TestFramesAndPaths:
    def test_factory_frame_shape(self):
        sim = TwinSimulator(seed=42)
        frames = [sim.step(0.25)[1] for _ in range(8)]
        for frame in frames:
            assert set(frame["fac"]) == set(FACTORY_IDS)
            for fac in frame["fac"].values():
                assert set(fac) >= {"v", "c"}
                assert all(len(v) == 4 for v in fac["v"])
                assert all(len(c) == 2 and c[1] in range(6) for c in fac["c"])
        with_kpis = [f for f in frames if "l" in f["fac"]["sz"]]
        assert 1 <= len(with_kpis) <= 3  # line KPIs go out about once a second, not every frame

    def test_changed_cells_are_reported_once(self):
        sim = TwinSimulator(seed=42, warmup=0.0)
        changed = []
        for _ in range(400):
            _, frame = sim.step(0.25)
            changed.extend(frame["fac"]["tij"]["c"])
        cells = sim.factory_sims["tij"].all_cells
        # the last reported state of every reported cell matches reality
        last = {cid: state for cid, state in changed}
        assert last and all(cells[cid].state == state for cid, state in last.items())

    def test_coalescing_keeps_cell_changes_and_the_latest_line_kpis(self):
        sub = _Subscriber()
        sub.merge_state({"seq": 1, "t": "x", "sites": {}, "sh": [], "sn": [],
                         "fac": {"sz": {"v": [["a", 0, 0, 0]], "c": [["c1", 4], ["c2", 0]], "l": [["L", 0.5, 0, 0, 0, 0]]}}})
        sub.merge_state({"seq": 2, "t": "x", "sites": {}, "sh": [], "sn": [],
                         "fac": {"sz": {"v": [["a", 1, 1, 0]], "c": [["c1", 0]]}}})
        fac = sub.state["fac"]["sz"]
        assert dict(map(tuple, fac["c"])) == {"c1": 0, "c2": 0}  # union, newest wins
        assert fac["v"] == [["a", 1, 1, 0]]
        assert fac["l"] == [["L", 0.5, 0, 0, 0, 0]]  # kept from the earlier frame

    def test_walkway_paths_follow_graph_edges(self):
        sim = TwinSimulator(seed=42)
        f = sim.factory_sims["sz"]
        adj = f.adj
        nodes = list(f.nodes)
        for a, b in [(nodes[0], nodes[-1]), (nodes[3], nodes[10]), (nodes[5], nodes[5])]:
            path = f.path(a, b)
            assert path[0] == a and path[-1] == b
            assert all(q in adj[p] for p, q in zip(path, path[1:]))

    def test_simulation_never_changes_real_data(self):
        before = copy.deepcopy((mock_data.inventory_items, mock_data.orders, mock_data.backlog_items))
        sim = TwinSimulator(seed=42)
        for _ in range(3000):
            sim.step(0.25)
        assert (mock_data.inventory_items, mock_data.orders, mock_data.backlog_items) == before

    def test_factory_history_is_deterministic(self):
        a, b = TwinSimulator(seed=9), TwinSimulator(seed=9)
        for _ in range(1500):
            a.step(0.25)
            b.step(0.25)
        for fid in FACTORY_IDS:
            assert a.factory_sims[fid].block() == b.factory_sims[fid].block()
