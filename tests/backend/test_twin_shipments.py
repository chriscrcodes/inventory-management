"""
Tests for cargo shipments: mode selection, routes, bounds and the restocking link.
"""
import itertools

import pytest

import mock_data
from twin import shipments as shp
from twin.models import ShipmentList, TwinSnapshot
from twin.routes import ROAD, SEA
from twin.simulator import TwinSimulator
from twin.sites import all_sites
from twin.stream import MAX_NEW_SHIPMENTS, _Subscriber, hub

SITE = {s["id"]: s for s in all_sites()}


def _run(sim, steps):
    events = []
    for _ in range(steps):
        got, _frame = sim.step(0.25)
        events.extend(got)
    return events


class TestModeSelection:
    @pytest.mark.parametrize(
        "src, dst, urgency, expected",
        [
            ("tij", "sf", "normal", "truck"), ("sf", "tij", "high", "truck"),  # same region, short haul
            ("wro", "lon", "normal", "truck"), ("lon", "wro", "high", "truck"),
            ("sz", "tyo", "normal", "ship"), ("sz", "tyo", "low", "ship"), ("sz", "tyo", "high", "plane"),
            ("sz", "sf", "normal", "ship"), ("sz", "lon", "normal", "ship"), ("sz", "lon", "high", "plane"),
            ("wro", "sf", "normal", "plane"), ("wro", "tyo", "low", "plane"),  # no port at Wroclaw
            ("tij", "lon", "normal", "plane"), ("tij", "tyo", "low", "plane"),  # no port at Tijuana
            ("sf", "lon", "normal", "ship"), ("sf", "lon", "high", "plane"),
        ],
    )
    def test_pick_mode(self, src, dst, urgency, expected):
        assert shp.pick_mode(SITE[src], SITE[dst], urgency) == expected

    def test_every_site_pair_gets_a_mode(self):
        for a, b in itertools.permutations(SITE, 2):
            for urgency in ("high", "normal", "low"):
                assert shp.pick_mode(SITE[a], SITE[b], urgency) in ("truck", "ship", "plane")


class TestRoutes:
    @staticmethod
    def _close(point, site):
        return abs(point[0] - site["lat"]) < 0.5 and abs(point[1] - site["lng"]) < 0.5

    def test_plane_routes_are_the_bare_endpoints(self):
        route = shp.route_for(SITE["wro"], SITE["tyo"], "plane")
        assert len(route) == 2

    @pytest.mark.parametrize("pair", [tuple(p) for p in SEA], ids=lambda p: "-".join(sorted(p)))
    def test_sea_routes_connect_their_ports_both_ways(self, pair):
        a, b = pair
        for src, dst in ((a, b), (b, a)):
            route = shp.route_for(SITE[src], SITE[dst], "ship")
            assert len(route) > 2
            assert self._close(route[0], SITE[src]) and self._close(route[-1], SITE[dst])

    @pytest.mark.parametrize("pair", [tuple(p) for p in ROAD], ids=lambda p: "-".join(sorted(p)))
    def test_road_routes_connect_their_sites(self, pair):
        a, b = pair
        route = shp.route_for(SITE[a], SITE[b], "truck")
        assert len(route) > 2
        assert self._close(route[0], SITE[a]) and self._close(route[-1], SITE[b])

    def test_unknown_pair_falls_back_to_the_endpoints(self):
        assert len(shp.route_for(SITE["tij"], SITE["wro"], "ship")) == 2

    def test_route_lengths_are_plausible(self):
        sea = shp.route_for(SITE["sz"], SITE["lon"], "ship")
        km = shp.polyline_km([tuple(p) for p in sea])
        assert 15000 < km < 25000  # the Suez route is far longer than the great circle (~9,600 km)

    @pytest.mark.parametrize("days, expected", [(0.5, 75.0), (3, 75.0), (10, 150.0), (20, 300.0), (28, 420.0), (400, 480.0)])
    def test_duration_is_compressed_and_clamped(self, days, expected):
        assert shp.duration_for(days) == expected


class TestShipmentBook:
    def test_active_is_bounded_and_the_rest_wait(self):
        book = shp.ShipmentBook()
        for n in range(shp.MAX_ACTIVE + 10):
            book.request({"duration": 50.0})
        book.start_queued(0.0)
        assert len(book.active) == shp.MAX_ACTIVE
        assert len(book.queue) == 10

    def test_queue_is_bounded(self):
        book = shp.ShipmentBook()
        for _ in range(shp.QUEUE_MAX + 5):
            book.request({"duration": 50.0})
        assert len(book.queue) == shp.QUEUE_MAX and book.dropped == 5

    def test_progress_and_arrival(self):
        book = shp.ShipmentBook()
        book.request({"duration": 20.0})
        book.start_queued(100.0)
        assert book.advance(110.0) == ([], []) and book.active[0]["progress"] == 0.5
        arrived, departed = book.advance(120.0)
        assert departed == []
        assert len(arrived) == 1 and arrived[0]["status"] == "arrived" and not book.active
        assert list(book.recent) == arrived

    def test_recent_is_bounded(self):
        book = shp.ShipmentBook()
        for _ in range(shp.RECENT_KEEP + 7):
            book.request({"duration": 1.0})
            book.start_queued(0.0)
            book.advance(5.0)
        assert len(book.recent) == shp.RECENT_KEEP

    def test_frame_reports_new_shipments_once(self):
        book = shp.ShipmentBook()
        book.request({"duration": 30.0})
        book.start_queued(0.0)
        first, second = book.frame(), book.frame()
        assert len(first["sn"]) == 1 and first["sh"][0][0] == "shp-0001"
        assert second["sn"] == [] and len(second["sh"]) == 1


@pytest.fixture(scope="module")
def run():
    sim = TwinSimulator(seed=42)
    return sim, _run(sim, 6000)  # about 25 simulated minutes


class TestPads:
    """Ships and planes leaving a factory load at its berth/apron, one at a time."""

    @staticmethod
    def _book():
        return shp.ShipmentBook(pads={"sz": {"ship": True, "plane": True}, "wro": {"ship": False, "plane": True}})

    @staticmethod
    def _ship(site="sz", mode="ship", duration=60.0):
        return {"from_site": site, "to_site": "sf", "mode": mode, "duration": duration}

    def test_a_ship_loads_before_it_departs(self):
        book = self._book()
        book.request(self._ship())
        (s,) = book.start_queued(100.0)
        assert s["status"] == "loading" and s["progress"] == 0.0
        assert s["depart"] == 100.0 + shp.LOAD_SECONDS
        _, departed = book.advance(100.0 + shp.LOAD_SECONDS / 2)
        assert departed == [] and s["status"] == "loading" and s["progress"] == 0.0
        _, departed = book.advance(100.0 + shp.LOAD_SECONDS)
        assert departed == [s] and s["status"] == "in_transit"

    def test_trucks_and_padless_sites_depart_at_once(self):
        book = self._book()
        book.request(self._ship(mode="truck"))
        book.request(self._ship(site="wro", mode="ship"))  # Wroclaw has no berth
        book.request(self._ship(site="lon", mode="ship"))  # warehouses have no pads here
        started = book.start_queued(0.0)
        assert [s["status"] for s in started] == ["in_transit"] * 3

    def test_one_vehicle_per_pad(self):
        book = self._book()
        book.request(self._ship())
        book.request(self._ship())
        first = book.start_queued(0.0)
        assert len(first) == 1 and len(book.queue) == 1  # the berth is busy
        book.advance(shp.LOAD_SECONDS)  # the first leaves
        # ... but it is still sliding out of the berth: the pad stays reserved until it has cleared
        assert book.start_queued(shp.LOAD_SECONDS) == []
        second = book.start_queued(shp.LOAD_SECONDS + shp.PAD_CLEAR_SECONDS["ship"])
        assert len(second) == 1 and second[0]["status"] == "loading" and not book.queue

    def test_ship_and_plane_pads_are_independent(self):
        book = self._book()
        book.request(self._ship(mode="ship"))
        book.request(self._ship(mode="plane"))
        assert len(book.start_queued(0.0)) == 2

    def test_waiting_for_a_pad_is_limited(self):
        book = self._book()
        book.request(self._ship())
        book.request(self._ship())
        book.start_queued(0.0)
        assert book.start_queued(10.0) == []  # still waiting
        started = book.start_queued(shp.PAD_WAIT_MAX + 1.0)  # gives up waiting and goes
        assert len(started) == 1

    def test_loading_shipments_count_against_the_active_cap(self):
        book = self._book()
        for _ in range(shp.MAX_ACTIVE + 3):
            book.request(self._ship(mode="truck"))
        book.start_queued(0.0)
        assert len(book.active) == shp.MAX_ACTIVE

    def test_frame_reports_loading_status_code(self):
        book = self._book()
        book.request(self._ship())
        book.start_queued(0.0)
        frame = book.frame()
        assert frame["sh"][0][2] == shp.STATUS_CODES["loading"] and frame["sn"][0]["status"] == "loading"


class TestSimulatedShipments:
    def test_production_shipments_appear_in_all_three_modes(self, run):
        sim, events = run
        modes = {e["params"]["mode"] for e in events if e["type"] == "shipment.departed"}
        assert modes == {"truck", "ship", "plane"}

    def test_production_goes_from_a_factory_to_a_warehouse(self, run):
        _, events = run
        warehouses = {"sf", "lon", "tyo"}
        factories = {"sz", "wro", "tij", "sz2", "sz3", "wro2", "tij2"}
        for e in events:
            if e["type"] == "shipment.departed":
                assert e["params"]["from"] in factories and e["params"]["to"] in warehouses
                assert e["site"] == e["params"]["from"]
            if e["type"] == "shipment.arrived":
                assert e["site"] == e["params"]["to"]

    def test_factory_ships_and_planes_load_then_depart(self):
        events = _run(TwinSimulator(seed=42, warmup=0.0), 5000)
        loading = {e["params"]["shipment"]: e for e in events if e["type"] == "shipment.loading"}
        departed = {e["params"]["shipment"]: e for e in events if e["type"] == "shipment.departed"}
        assert loading
        for sid, e in loading.items():
            assert e["params"]["mode"] in ("ship", "plane")
            assert e["seq"] < departed[sid]["seq"] if sid in departed else True
        # trucks never load at a pad
        assert all(e["params"]["mode"] != "truck" for e in loading.values())

    def test_a_pad_never_holds_two_loading_vehicles(self):
        sim = TwinSimulator(seed=42, warmup=0.0)
        for _ in range(5000):
            sim.step(0.25)
            seen = {}
            for s in sim.book.active:
                if s["status"] == "loading":
                    key = (s["from_site"], s["mode"])
                    assert key not in seen, key
                    seen[key] = s["id"]

    def test_every_arrival_was_a_departure(self):
        # No pre-roll: its events are not returned by step(), so an early arrival would look orphaned
        events = _run(TwinSimulator(seed=42, warmup=0.0), 4000)
        assert any(e["type"] == "shipment.arrived" for e in events)
        departed = {e["params"]["shipment"] for e in events if e["type"] == "shipment.departed"}
        for e in events:
            if e["type"] == "shipment.arrived":
                assert e["params"]["shipment"] in departed

    def test_bounds_hold_over_a_long_run(self, run):
        sim, _ = run
        assert len(sim.book.active) <= shp.MAX_ACTIVE
        assert len(sim.book.recent) <= shp.RECENT_KEEP
        assert len(sim.book.queue) <= shp.QUEUE_MAX
        assert all(len(s.pending_inbound) <= 20 for s in sim.sites.values())

    def test_shipment_ids_are_unique(self, run):
        sim, _ = run
        ids = [s["id"] for s in sim.book.active] + [s["id"] for s in sim.book.recent]
        assert len(ids) == len(set(ids))

    def test_progress_is_within_bounds(self, run):
        sim, _ = run
        assert all(0 <= s["progress"] < 1 for s in sim.book.active)
        assert all(s["progress"] == 1 for s in sim.book.recent)

    def test_arrived_goods_are_delivered_by_the_next_inbound_truck(self):
        sim = TwinSimulator(seed=42, warmup=0.0)
        site = sim.sites["tyo"]
        sku = next(iter(site.rack_by_sku))
        site.pending_inbound.append({"sku": sku, "name": "Test goods", "qty": 77})
        events = _run(sim, 1200)
        assert any(e["type"] == "receipt.unloaded" and e["site"] == "tyo" and e["params"]["sku"] == sku and e["params"]["qty"] == 77
                   for e in events)

    def test_without_the_enterprise_there_are_no_shipments(self):
        sim = TwinSimulator(seed=42, warmup=0.0, enterprise=False)
        events = _run(sim, 2000)
        assert not sim.book.active and not any(e["type"].startswith("shipment") for e in events)

    def test_shipments_never_change_real_data(self):
        import copy
        before = copy.deepcopy((mock_data.inventory_items, mock_data.orders, mock_data.backlog_items))
        _run(TwinSimulator(seed=42), 3000)
        assert (mock_data.inventory_items, mock_data.orders, mock_data.backlog_items) == before


def _two_supplier_order(client):
    forecasts = client.get("/api/demand").json()
    first = forecasts[0]
    second = next(f for f in forecasts if f["supplier_name"] != first["supplier_name"])
    items = [{"sku": first["item_sku"], "quantity": 10}, {"sku": second["item_sku"], "quantity": 20}]
    response = client.post("/api/restocking-orders", json={"budget": 10_000_000, "items": items})
    assert response.status_code == 201
    return response.json(), first, second


class TestRestockingLink:
    def test_order_launches_one_shipment_per_supplier_with_the_real_lead_time(self, client):
        order, first, second = _two_supplier_order(client)
        hub.tick(8)
        restock = [s for s in hub.sim.book.active + list(hub.sim.book.recent) if s["source"] == "restocking"]
        assert len(restock) == 2
        assert {s["cargo"]["supplier"] for s in restock} == {first["supplier_name"], second["supplier_name"]}
        assert all(s["cargo"]["order_id"] == order["id"] for s in restock)
        by_supplier = {s["cargo"]["supplier"]: s for s in restock}
        assert by_supplier[first["supplier_name"]]["real_days"] == first["lead_time_days"]
        assert by_supplier[second["supplier_name"]]["real_days"] == second["lead_time_days"]
        for s in restock:
            assert s["from_site"] in ("sz", "wro", "tij") and s["to_site"] in ("sf", "lon", "tyo")

    def test_origin_is_stable_for_a_supplier(self, client):
        _two_supplier_order(client)
        hub.tick(8)
        _two_supplier_order(client)
        hub.tick(8)
        origins = {}
        for s in hub.sim.book.active + list(hub.sim.book.recent):
            if s["source"] == "restocking":
                origins.setdefault(s["cargo"]["supplier"], set()).add(s["from_site"])
        assert origins and all(len(v) == 1 for v in origins.values())

    def test_each_order_is_launched_once(self, client):
        _two_supplier_order(client)
        hub.tick(40)
        count = sum(1 for s in hub.sim.book.active + list(hub.sim.book.recent) if s["source"] == "restocking")
        assert count == 2

    def test_order_submitted_after_the_list_was_cleared_still_launches(self, client):
        _two_supplier_order(client)
        hub.tick(8)
        mock_data.submitted_orders.clear()  # cleared and refilled between two ticks
        _two_supplier_order(client)
        hub.tick(80)
        # A berth is reserved for ~100 s per ship now, so the later shipments may still be queued: count
        # the requests that were launched (active, arrived or waiting for their pad), not only the started
        restock = [
            s
            for s in hub.sim.book.active + list(hub.sim.book.recent) + list(hub.sim.book.queue)
            if s["source"] == "restocking"
        ]
        assert len(restock) == 4

    def test_departure_event_carries_the_restock_order_id(self, client):
        order, _, _ = _two_supplier_order(client)
        hub.tick(8)
        departed = [e for e in hub.sim.events if e["type"] == "shipment.departed" and e["params"]["restock"]]
        assert {e["params"]["restock"] for e in departed} == {order["id"]}


class TestShipmentEndpoints:
    def test_shipments_endpoint(self, client):
        hub.tick(40)
        data = client.get("/api/twin/shipments").json()
        assert ShipmentList(**data)
        assert data["active"]

    def test_snapshot_includes_shipments_and_in_flight(self, client):
        hub.tick(40)
        data = client.get("/api/twin/snapshot").json()
        assert TwinSnapshot(**data)
        assert data["shipments"] and len(data["in_flight"]) == len([s for s in data["shipments"] if s["status"] != "arrived"])


class TestStreamCarriesShipments:
    def test_new_shipments_survive_frame_coalescing(self):
        sub = _Subscriber()
        for n in range(3):
            sub.merge_state({"seq": n, "t": "x", "sites": {}, "sh": [[f"shp-{n}", 0.1, 1]], "sn": [{"id": f"shp-{n}"}]})
        assert [s["id"] for s in sub.state["sn"]] == ["shp-0", "shp-1", "shp-2"]
        assert sub.state["sh"] == [["shp-2", 0.1, 1]]  # progress is just the latest

    def test_held_new_shipments_are_bounded(self):
        sub = _Subscriber()
        for n in range(MAX_NEW_SHIPMENTS + 10):
            sub.merge_state({"seq": n, "t": "x", "sites": {}, "sh": [], "sn": [{"id": f"s{n}"}]})
        assert len(sub.state["sn"]) == MAX_NEW_SHIPMENTS
