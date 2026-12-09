"""
Tests for the campus (city) grouping and the demo plants added to it.
"""
import json
import zlib

import pytest

import mock_data
from twin import shipments as shp
from twin.enterprise import CATEGORIES, load_enterprise
from twin.factory_layout import build_factory_layout
from twin.hierarchy import build_hierarchy
from twin.models import CityMeta, Hierarchy, TwinSnapshot
from twin.simulator import TwinSimulator
from twin.sites import all_sites, cities
from twin.stream import hub

ORIGINALS = ["sz", "wro", "tij"]
ADDED = {"sz2": "sz", "sz3": "sz", "wro2": "wro", "tij2": "tij"}  # plant id -> city id
SITE = {s["id"]: s for s in all_sites()}


def _run(sim, steps):
    events = []
    for _ in range(steps):
        got, _frame = sim.step(0.25)
        events.extend(got)
    return events


class TestCityFields:
    def test_sites_endpoint_has_city_on_every_site(self, client):
        for site in client.get("/api/twin/sites").json():
            assert site["city"] and site["city_name"]
            if site["kind"] == "warehouse" or site["id"] in ORIGINALS:
                # A lone site is its own city
                assert site["city"] == site["id"] and site["city_name"] == site["name"]

    def test_added_plants_join_the_city_of_an_original(self, client):
        by_id = {s["id"]: s for s in client.get("/api/twin/sites").json()}
        for pid, city in ADDED.items():
            assert by_id[pid]["city"] == city
            assert by_id[pid]["city_name"] == by_id[city]["name"]
            assert by_id[pid]["truck_group"] == by_id[city]["truck_group"]
            # Close enough to cluster on the globe, apart enough not to share a point
            assert 0 < abs(by_id[pid]["lat"] - by_id[city]["lat"]) <= 0.05
            assert abs(by_id[pid]["lng"] - by_id[city]["lng"]) <= 0.05

    def test_original_site_order_is_unchanged(self, client):
        ids = [s["id"] for s in client.get("/api/twin/sites").json()]
        assert ids[:6] == ["sf", "lon", "tyo", "sz", "wro", "tij"]
        assert ids[6:] == ["sz2", "sz3", "wro2", "tij2"]

    def test_snapshot_carries_city(self, client):
        for pid, city in ADDED.items():
            site = client.get(f"/api/twin/snapshot?site={pid}").json()["sites"][0]
            assert site["city"] == city
        warehouse = client.get("/api/twin/snapshot?site=lon").json()["sites"][0]
        assert warehouse["city"] == "lon" and warehouse["city_name"] == "London"

    def test_hierarchy_site_nodes_carry_city_and_others_do_not(self, client):
        data = client.get("/api/twin/hierarchy").json()
        assert Hierarchy(**data)
        for node in data["nodes"]:
            if node["level"] == "site":
                assert node["city"] and node["city_name"]
            else:
                assert node["city"] is None and node["city_name"] is None
        by_id = {n["id"]: n for n in data["nodes"]}
        assert by_id["sz3"]["city"] == "sz" and by_id["sz3"]["city_name"] == "Shenzhen"


class TestCitiesEndpoint:
    def test_groups_sites_by_city(self, client):
        response = client.get("/api/twin/cities")
        assert response.status_code == 200
        data = response.json()
        assert [CityMeta(**c) for c in data]
        assert [c["id"] for c in data] == ["sf", "lon", "tyo", "sz", "wro", "tij"]
        by_id = {c["id"]: c for c in data}
        assert by_id["sz"]["site_ids"] == ["sz", "sz2", "sz3"]
        assert by_id["wro"]["site_ids"] == ["wro", "wro2"]
        assert by_id["tij"]["site_ids"] == ["tij", "tij2"]
        assert by_id["sf"]["kind_counts"] == {"warehouse": 1, "factory": 0}
        assert by_id["sz"]["kind_counts"] == {"warehouse": 0, "factory": 3}
        # Every site belongs to exactly one city
        assert sorted(s for c in data for s in c["site_ids"]) == sorted(SITE)

    def test_city_caps_are_the_or_of_its_buildings(self):
        by_id = {c["id"]: c for c in cities()}
        assert by_id["sz"]["caps"] == {"port": True, "airfield": True}  # sz has both, sz3 none
        assert by_id["wro"]["caps"] == {"port": False, "airfield": True}
        assert by_id["tij"]["caps"] == {"port": False, "airfield": True}
        for cid, c in by_id.items():
            members = [SITE[s] for s in c["site_ids"]]
            assert c["caps"]["port"] == any(m["caps"]["port"] for m in members)
            assert c["caps"]["airfield"] == any(m["caps"]["airfield"] for m in members)

    def test_city_position_is_its_first_site(self):
        for c in cities():
            first = SITE[c["site_ids"][0]]
            assert (c["lat"], c["lng"]) == (first["lat"], first["lng"])


class TestAddedPlants:
    @pytest.mark.parametrize("pid", list(ADDED))
    def test_layout_is_valid(self, pid):
        factory = next(f for f in load_enterprise().factories if f.id == pid)
        layout = build_factory_layout(factory)
        assert 15 <= len(layout["cells"]) <= 25
        area_ids = {a.id for a in factory.areas}
        assert {"pack", "mat"} <= area_ids
        classes = {c["cls"] for c in layout["cells"]}
        assert {"maintenance_bench", "agv_charger"} <= classes
        assert layout["bench"] is not None
        floor = {"x": 0, "z": 0, "w": layout["width"], "d": layout["depth"]}
        for c in layout["cells"]:
            r = c["rect"]
            assert abs(r["x"]) + r["w"] / 2 <= floor["w"] / 2 + 1e-6 and abs(r["z"]) + r["d"] / 2 <= floor["d"] / 2 + 1e-6, c["id"]
        assert bool(layout["berth"]) == factory.caps.port and bool(layout["apron"]) == factory.caps.airfield

    @pytest.mark.parametrize("pid", list(ADDED))
    def test_layout_is_deterministic(self, pid):
        factory = next(f for f in load_enterprise().factories if f.id == pid)
        assert json.dumps(build_factory_layout(factory)) == json.dumps(build_factory_layout(factory))

    def test_plants_differ_from_their_city_original(self):
        by_id = {f.id: f for f in load_enterprise().factories}

        def mix(f):
            return sorted(c.cls for a in f.areas for l in a.lines for c in l.cells)
        for pid, city in ADDED.items():
            assert mix(by_id[pid]) != mix(by_id[city])
        assert by_id["sz3"].caps.model_dump() == {"port": False, "airfield": False}
        assert by_id["sz2"].caps.model_dump() == {"port": False, "airfield": True}

    def test_only_tijuana_makes_actuators(self):
        for f in load_enterprise().factories:
            assert ("Actuators" in f.categories) == (f.id == "tij")
            assert set(f.categories) <= set(CATEGORIES)
            for a in f.areas:
                assert a.category != "Actuators" or f.id == "tij"

    def test_hierarchy_counts(self):
        tree = build_hierarchy(mock_data.inventory_items)["nodes"]
        assert 200 < len(tree) < 300
        for pid in ADDED:
            nodes = [n for n in tree if n["site_id"] == pid]
            assert sum(n["level"] == "site" for n in nodes) == 1
            assert sum(n["level"] == "cell" for n in nodes) >= 15

    @pytest.mark.parametrize("pid", list(ADDED))
    def test_snapshot_per_plant(self, client, pid):
        data = client.get(f"/api/twin/snapshot?site={pid}").json()
        assert [s["id"] for s in data["sites"]] == [pid]
        assert TwinSnapshot(**data)
        site = data["sites"][0]
        assert site["factory"] and set(site["factory"]["cells"]) == {c["id"] for c in site["layout"]["cells"]}


class TestAddedPlantsRun:
    def test_stream_frames_include_every_plant(self):
        sim = TwinSimulator(seed=42)
        _, frame = sim.step(0.25)
        assert set(frame["fac"]) == set(ORIGINALS) | set(ADDED)

    def test_same_seed_gives_identical_runs(self):
        runs = []
        for _ in range(2):
            sim = TwinSimulator(seed=42)
            events = _run(sim, 800)
            runs.append((events, sim.state_frame()["fac"], [s["id"] for s in sim.book.active]))
        assert runs[0] == runs[1]

    def test_added_plants_make_and_ship_pallets(self):
        events = _run(TwinSimulator(seed=42), 4000)
        for pid in ADDED:
            assert any(e["type"] == "production.pallet_ready" and e["site"] == pid for e in events), pid
        departed = [e for e in events if e["type"] == "shipment.departed" and e["params"]["from"] in ADDED]
        assert departed
        # sz3 has no port or airfield of its own but shares its city's (and is in another truck group)
        assert {e["params"]["mode"] for e in departed if e["params"]["from"] == "sz3"} <= {"ship", "plane"}

    def test_restocking_origin_pool_is_the_original_plants(self):
        sim = TwinSimulator(seed=42, warmup=0.0)
        assert [m["id"] for m in sim._restock_pool] == ORIGINALS

    def test_restocking_origins_match_the_original_three_way_hash(self, client):
        forecasts = client.get("/api/demand").json()
        suppliers = []
        for f in forecasts:
            if f["supplier_name"] not in suppliers:
                suppliers.append(f["supplier_name"])
        items = [{"sku": next(f for f in forecasts if f["supplier_name"] == s)["item_sku"], "quantity": 10} for s in suppliers[:3]]
        assert client.post("/api/restocking-orders", json={"budget": 10_000_000, "items": items}).status_code == 201
        hub.tick(8)
        restock = [s for s in hub.sim.book.active + list(hub.sim.book.recent) if s["source"] == "restocking"]
        assert restock
        for s in restock:
            # What the origin was when there were only 3 plants: crc32 over the original ids
            assert s["from_site"] == ORIGINALS[zlib.crc32(s["cargo"]["supplier"].encode()) % 3]


class TestShortAndBareRoutes:
    def test_added_plants_use_the_baked_lane_of_their_city(self):
        route = shp.route_for(SITE["sz3"], SITE["tyo"], "ship")
        assert len(route) > 2  # the Shenzhen-Tokyo sea lane, not the bare line

    def test_no_baked_route_falls_back_to_the_great_circle(self):
        route = shp.route_for(SITE["sz2"], SITE["lon"], "plane")
        assert route == [[SITE["sz2"]["lat"], SITE["sz2"]["lng"]], [SITE["lon"]["lat"], SITE["lon"]["lng"]]]
        truck = shp.route_for(SITE["tij2"], SITE["lon"], "truck")
        assert len(truck) == 2

    def test_same_coordinates_do_not_break_mode_route_or_duration(self):
        a = SITE["sz"]
        twin = {**a, "id": "szx"}  # same point, same city: km == 0
        mode = shp.pick_mode(a, twin, "normal")
        assert mode == "truck"
        route = shp.route_for(a, twin, mode)
        days = shp.natural_days(mode, a, twin, route)
        assert days > 0
        assert shp.duration_for(days) == shp.MIN_DURATION

    def test_every_pair_still_gets_a_mode_and_a_clamped_duration(self):
        for a in SITE.values():
            for b in SITE.values():
                if a is b:
                    continue
                mode = shp.pick_mode(a, b, "normal")
                days = shp.natural_days(mode, a, b, shp.route_for(a, b, mode))
                assert shp.MIN_DURATION <= shp.duration_for(days) <= shp.MAX_DURATION
