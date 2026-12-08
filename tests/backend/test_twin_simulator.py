"""
Tests for the Digital Twin operations simulator.
"""
import copy

import pytest

import mock_data
from twin.simulator import RING_SIZE, TwinSimulator


def _run(sim, steps):
    events = []
    for _ in range(steps):
        got, _frame = sim.step(0.25)
        events.extend(got)
    return events


class TestSimulatorDeterminism:
    def test_same_seed_same_history(self):
        a, b = TwinSimulator(seed=7), TwinSimulator(seed=7)
        assert _run(a, 500) == _run(b, 500)
        assert a.state_frame() == b.state_frame()

    def test_different_seeds_diverge(self):
        assert _run(TwinSimulator(seed=1), 500) != _run(TwinSimulator(seed=2), 500)

    def test_sim_clock_never_reads_the_wall_clock(self):
        """Two runs started at different real moments still carry identical timestamps."""
        first = TwinSimulator(seed=3)
        second = TwinSimulator(seed=3)
        assert first.sim_time == second.sim_time


@pytest.fixture(scope="module")
def long_run():
    sim = TwinSimulator(seed=42)
    events = _run(sim, 10_000)  # about 40 simulated minutes
    return sim, events


class TestSimulatorBehaviour:

    def test_stock_overlay_stays_within_band(self, long_run):
        sim, _ = long_run
        for site in sim.sites.values():
            for rack in site.racks.values():
                band = int(0.4 * 3 * rack["reorder_point"])
                assert -band <= rack["delta"] <= band
                assert rack["qty_live"] >= 0

    def test_ring_buffer_is_bounded(self, long_run):
        sim, events = long_run
        assert len(events) > RING_SIZE  # plenty happened ...
        assert len(sim.events) == RING_SIZE  # ... but only the last RING_SIZE are kept

    def test_stock_alerts_are_edge_triggered(self, long_run):
        """A rack never reports the same stock state twice in a row."""
        _, events = long_run
        last = {}
        for e in events:
            if e["type"].startswith("stock."):
                key = (e["site"], e["params"]["sku"])
                assert last.get(key) != e["type"], f"repeated {e['type']} for {key}"
                last[key] = e["type"]

    def test_events_reference_real_data(self, long_run):
        _, events = long_run
        skus = {i["sku"] for i in mock_data.inventory_items} | {b["item_sku"] for b in mock_data.backlog_items}
        order_numbers = {o["order_number"] for o in mock_data.orders}
        for e in events:
            sku = e["params"].get("sku")
            order = e["params"].get("order")
            assert sku is None or sku in skus, e
            assert order is None or order in order_numbers, e

    def test_all_event_kinds_happen(self, long_run):
        _, events = long_run
        kinds = {e["type"] for e in events}
        assert {"truck.arrived", "truck.docked", "truck.departed", "order.pick_started",
                "order.picked", "order.shipped", "receipt.unloaded", "order.backordered"} <= kinds

    def test_every_shipped_order_was_picked_first(self):
        # No pre-roll here: the pre-roll's own events are not returned by step(), so an order
        # picked during it would look like it was shipped without being picked.
        events = _run(TwinSimulator(seed=42, warmup=0.0), 4000)
        started = set()
        assert any(e["type"] == "order.shipped" for e in events)
        for e in events:
            if e["type"] == "order.pick_started":
                started.add((e["site"], e["params"]["order"]))
            if e["type"] == "order.shipped":
                assert (e["site"], e["params"]["order"]) in started

    def test_docks_hold_at_most_one_truck(self, long_run):
        sim, _ = long_run
        for site in sim.sites.values():
            docks = [t.dock_id for t in site.trucks]
            assert len(docks) == len(set(docks))

    def test_event_seq_is_strictly_increasing(self, long_run):
        _, events = long_run
        seqs = [e["seq"] for e in events]
        assert seqs == sorted(set(seqs))

    def test_vehicles_stay_on_the_floor_and_move(self):
        sim = TwinSimulator(seed=42, warmup=0.0)
        seen = {}
        for _ in range(800):
            sim.step(0.25)
            for site in sim.sites.values():
                lim_x = site.far_x + 1
                for v in site.vehicles:
                    assert abs(v.x) <= lim_x and abs(v.z) <= abs(site.inbound[0]["z"]) + 3
                    seen.setdefault(v.id, set()).add((round(v.x), round(v.z)))
        assert all(len(positions) > 1 for positions in seen.values()), "some vehicle never moved"

    def test_simulation_never_changes_real_data(self):
        before = copy.deepcopy((mock_data.inventory_items, mock_data.orders, mock_data.backlog_items))
        _run(TwinSimulator(seed=42), 2000)
        assert (mock_data.inventory_items, mock_data.orders, mock_data.backlog_items) == before

    def test_state_frame_shape(self):
        sim = TwinSimulator(seed=42)
        _, frame = sim.step(0.25)
        assert set(frame) == {"seq", "t", "sites", "sh", "sn", "fac"}
        assert set(frame["sites"]) == {"sf", "lon", "tyo"}
        for site in frame["sites"].values():
            assert len(site["v"]) == 5  # 3 forklifts + 2 AGVs
            assert all(len(v) == 4 for v in site["v"])
