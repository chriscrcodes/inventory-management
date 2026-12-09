"""
Tests for the demo factory floor plans and the factory snapshot.
"""
import copy

import pytest

import mock_data
from twin.enterprise import CLASSES, load_enterprise
from twin.factory_layout import FLOOR_D, FLOOR_W, build_factory_layout
from twin.hierarchy import build_hierarchy
from twin.models import FactoryLayout, TwinSnapshot

FACTORIES = load_enterprise().factories
IDS = [f.id for f in FACTORIES]


@pytest.fixture(params=FACTORIES, ids=IDS)
def plan(request):
    return request.param, build_factory_layout(request.param)


def _overlap(a, b):
    return abs(a["x"] - b["x"]) < (a["w"] + b["w"]) / 2 - 1e-6 and abs(a["z"] - b["z"]) < (a["d"] + b["d"]) / 2 - 1e-6


def _inside(inner, outer, tol=0.02):
    return (outer["x"] - outer["w"] / 2 - tol <= inner["x"] - inner["w"] / 2
            and inner["x"] + inner["w"] / 2 <= outer["x"] + outer["w"] / 2 + tol
            and outer["z"] - outer["d"] / 2 - tol <= inner["z"] - inner["d"] / 2
            and inner["z"] + inner["d"] / 2 <= outer["z"] + outer["d"] / 2 + tol)


class TestFactoryLayout:
    def test_validates_against_model(self, plan):
        assert FactoryLayout(**plan[1])

    def test_one_layout_cell_per_defined_cell(self, plan):
        factory, layout = plan
        defined = {f"{factory.id}/{a.id}/{l.id}/{c.id}" for a in factory.areas for l in a.lines for c in l.cells}
        assert {c["id"] for c in layout["cells"]} == defined
        assert len(layout["cells"]) == len(defined)

    def test_everything_is_on_the_floor(self, plan):
        _, layout = plan
        floor = {"x": 0.0, "z": 0.0, "w": FLOOR_W, "d": FLOOR_D}
        for c in layout["cells"]:
            assert _inside(c["rect"], floor), c["id"]
        for a in layout["areas"]:
            assert _inside(a["rect"], floor), a["id"]

    def test_areas_do_not_overlap(self, plan):
        _, layout = plan
        for i, a in enumerate(layout["areas"]):
            for b in layout["areas"][i + 1:]:
                assert not _overlap(a["rect"], b["rect"]), (a["id"], b["id"])

    def test_cells_do_not_overlap_each_other(self, plan):
        _, layout = plan
        cells = layout["cells"]
        for i, a in enumerate(cells):
            for b in cells[i + 1:]:
                assert not _overlap(a["rect"], b["rect"]), (a["id"], b["id"])

    def test_cells_and_lines_sit_inside_their_area(self, plan):
        _, layout = plan
        areas = {a["id"]: a["rect"] for a in layout["areas"]}
        lines = {l["id"]: l for l in layout["lines"]}
        for line in lines.values():
            assert _inside(line["rect"], areas[line["area_id"]]), line["id"]
        for c in layout["cells"]:
            assert _inside(c["rect"], lines[c["line_id"]]["rect"]), c["id"]

    def test_conveyors_link_consecutive_production_cells(self, plan):
        _, layout = plan
        cells = {c["id"]: c for c in layout["cells"]}
        for cv in layout["conveyors"]:
            a, b = cells[cv["from_cell"]], cells[cv["to_cell"]]
            assert a["line_id"] == b["line_id"] and b["order"] == a["order"] + 1
            assert not a["static"] and not b["static"]
            assert cv["x1"] > cv["x0"]

    def test_walkway_graph_is_connected_and_reaches_every_cell(self, plan):
        _, layout = plan
        nodes, edges = layout["graph"]["nodes"], layout["graph"]["edges"]
        adj = {n: set() for n in nodes}
        for a, b in edges:
            assert a in nodes and b in nodes, (a, b)
            adj[a].add(b)
            adj[b].add(a)
        start = next(iter(nodes))
        seen, todo = {start}, [start]
        while todo:
            for nxt in adj[todo.pop()]:
                if nxt not in seen:
                    seen.add(nxt)
                    todo.append(nxt)
        assert seen == set(nodes)
        for c in layout["cells"]:
            assert f"{c['id']}#walk" in nodes, c["id"]

    def test_docks(self, plan):
        factory, layout = plan
        kinds = sorted(d["kind"] for d in layout["docks"])
        assert kinds == ["inbound", "outbound", "outbound"]
        assert all(d["id"].startswith(factory.id) for d in layout["docks"])

    def test_berth_only_with_a_port_and_apron_only_with_an_airfield(self, plan):
        factory, layout = plan
        assert bool(layout["berth"]) == factory.caps.port
        assert bool(layout["apron"]) == factory.caps.airfield

    def test_robots_and_statics_follow_the_class_table(self, plan):
        _, layout = plan
        for c in layout["cells"]:
            assert c["robot"] == bool(CLASSES[c["cls"]].get("robot"))
            assert c["static"] == bool(CLASSES[c["cls"]].get("static"))

    def test_there_is_a_maintenance_bench(self, plan):
        assert plan[1]["bench"] is not None

    def test_layout_is_deterministic(self, plan):
        factory, layout = plan
        assert build_factory_layout(factory) == layout


class TestHierarchyFootprints:
    def test_every_factory_node_has_a_footprint_matching_the_layout(self):
        tree = {n["id"]: n for n in build_hierarchy(mock_data.inventory_items)["nodes"]}
        for factory in FACTORIES:
            layout = build_factory_layout(factory)
            for c in layout["cells"]:
                assert tree[c["id"]]["local"] == c["rect"]
            for a in layout["areas"]:
                assert tree[a["id"]]["local"] == a["rect"]
            for line in layout["lines"]:
                assert tree[line["id"]]["local"] is not None


class TestFactorySnapshot:
    def test_factory_snapshot_by_id_and_name(self, client):
        by_id = client.get("/api/twin/snapshot?site=sz").json()
        by_name = client.get("/api/twin/snapshot?site=Shenzhen").json()
        assert [s["id"] for s in by_id["sites"]] == ["sz"] == [s["id"] for s in by_name["sites"]]
        site = by_id["sites"][0]
        assert site["kind"] == "factory" and site["demo"] is True
        assert site["layout"]["kind"] == "factory" and len(site["layout"]["cells"]) == 23
        assert TwinSnapshot(**by_id)

    def test_factory_block_covers_every_cell_and_line(self, client):
        site = client.get("/api/twin/snapshot?site=wro").json()["sites"][0]
        layout, block = site["layout"], site["factory"]
        assert set(block["cells"]) == {c["id"] for c in layout["cells"]}
        # KPIs are kept for production lines only (the store and the maintenance shop make nothing)
        producing = {c["line_id"] for c in layout["cells"] if not c["static"]}
        assert set(block["lines"]) == producing
        assert set(block["kpis"]) == {"lines_running", "avg_oee", "down_cells", "running_cells", "pallets_shipped"}

    def test_all_stays_the_three_warehouses(self, client):
        data = client.get("/api/twin/snapshot?site=all").json()
        assert [s["kind"] for s in data["sites"]] == ["warehouse"] * 3
        assert all(s["layout"]["kind"] == "warehouse" and s["factory"] is None for s in data["sites"])

    def test_enterprise_snapshot_has_every_site(self, client):
        data = client.get("/api/twin/snapshot?site=enterprise").json()
        assert [s["kind"] for s in data["sites"]] == ["warehouse"] * 3 + ["factory"] * 7
        assert TwinSnapshot(**data)

    def test_unknown_site_is_still_404(self, client):
        assert client.get("/api/twin/snapshot?site=Atlantis").status_code == 404

    def test_factory_snapshot_never_changes_real_data(self, client):
        before = copy.deepcopy((mock_data.inventory_items, mock_data.orders))
        client.get("/api/twin/snapshot?site=enterprise")
        assert (mock_data.inventory_items, mock_data.orders) == before
