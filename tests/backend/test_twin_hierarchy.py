"""
Tests for the ISA-95 equipment hierarchy (Enterprise > Site > Area > Line > Cell).
"""
import copy

import pytest
from pydantic import ValidationError

import mock_data
from twin.enterprise import CATEGORIES, CLASSES, EnterpriseDoc, load_enterprise
from twin.hierarchy import LEVELS, build_hierarchy
from twin.models import Hierarchy
from twin.sites import SITES, parse_location


@pytest.fixture
def tree():
    return build_hierarchy(mock_data.inventory_items)


def _by_id(tree):
    return {n["id"]: n for n in tree["nodes"]}


class TestHierarchyIntegrity:
    def test_validates_against_model(self, tree):
        assert Hierarchy(**tree)

    def test_single_enterprise_root(self, tree):
        roots = [n for n in tree["nodes"] if n["parent"] is None]
        assert [(r["id"], r["level"]) for r in roots] == [("cc", "enterprise")]

    def test_ids_unique(self, tree):
        ids = [n["id"] for n in tree["nodes"]]
        assert len(ids) == len(set(ids))

    def test_parent_links_levels_and_paths(self, tree):
        nodes = _by_id(tree)
        for node in tree["nodes"]:
            if node["parent"] is None:
                continue
            parent = nodes[node["parent"]]  # the parent exists
            assert LEVELS.index(node["level"]) == LEVELS.index(parent["level"]) + 1
            assert node["path"] == parent["path"] + [node["name"]]
            assert node["path_ids"] == parent["path_ids"] + [node["id"]]
            assert node["site_id"] == (node["id"] if node["level"] == "site" else parent["site_id"])

    def test_nodes_are_parents_before_children(self, tree):
        """The flat list is ordered so a client can build the tree in one pass."""
        seen = set()
        for node in tree["nodes"]:
            assert node["parent"] is None or node["parent"] in seen
            seen.add(node["id"])

    def test_size_is_reasonable(self, tree):
        assert 100 < len(tree["nodes"]) < 300

    def test_six_sites_with_geo(self, tree):
        sites = [n for n in tree["nodes"] if n["level"] == "site"]
        assert len(sites) == 10  # 3 warehouses + 7 factories
        assert all(s["geo"] and s["caps"] for s in sites)
        assert all(n["geo"] is None for n in tree["nodes"] if n["level"] != "site")

    def test_every_node_has_a_kpi_hook(self, tree):
        for node in tree["nodes"]:
            assert node["kpi"] == {"type": node["level"], "id": node["id"]}

    def test_building_does_not_change_inventory(self):
        before = copy.deepcopy(mock_data.inventory_items)
        build_hierarchy(mock_data.inventory_items)
        assert mock_data.inventory_items == before

    def test_is_deterministic(self):
        assert build_hierarchy(mock_data.inventory_items) == build_hierarchy(mock_data.inventory_items)


class TestWarehouseDerivation:
    """Warehouse nodes come from the real location codes."""

    def test_every_sku_is_in_exactly_one_cell_of_its_warehouse(self, tree):
        cells = [n for n in tree["nodes"] if n["level"] == "cell" and n["skus"]]
        for item in mock_data.inventory_items:
            holders = [c for c in cells if any(s["sku"] == item["sku"] for s in c["skus"]) and c["kind"] is None]
            warehouse = [c for c in holders if c["site_id"] in {s["id"] for s in SITES}]
            assert len(warehouse) == 1, item["sku"]
            site = next(s for s in SITES if s["id"] == warehouse[0]["site_id"])
            assert site["name"] == item["warehouse"]

    def test_slot_aisle_and_code_match_the_location(self, tree):
        nodes = _by_id(tree)
        for item in mock_data.inventory_items:
            letter, number = parse_location(item["location"])
            site = next(s for s in SITES if s["name"] == item["warehouse"])
            slot_id = f"{site['id']}/storage/aisle-{(number - 1) // 4 + 1}/slot-{letter}{number:02d}"
            assert slot_id in nodes, slot_id
            assert any(s["sku"] == item["sku"] for s in nodes[slot_id]["skus"])
            assert nodes[slot_id]["name"] == f"Slot {letter}-{number:02d}"

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_each_warehouse_has_receiving_storage_shipping(self, tree, site):
        areas = [n["name"] for n in tree["nodes"] if n["level"] == "area" and n["site_id"] == site["id"]]
        assert areas == ["Receiving", "Storage", "Shipping"]

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_dock_cells(self, tree, site):
        docks = [n for n in tree["nodes"] if n["site_id"] == site["id"] and n["cls"] in ("dock_inbound", "dock_outbound")]
        assert sum(d["cls"] == "dock_inbound" for d in docks) == 3
        assert sum(d["cls"] == "dock_outbound" for d in docks) == 2

    def test_footprints_roll_up(self, tree):
        """A parent's footprint contains the footprints of its children."""
        nodes = _by_id(tree)
        for node in tree["nodes"]:
            if node["local"] is None or node["parent"] is None:
                continue
            parent = nodes[node["parent"]]
            if parent["local"] is None:
                continue
            c, p = node["local"], parent["local"]
            assert c["w"] > 0 and c["d"] > 0
            assert p["x"] - p["w"] / 2 - 0.02 <= c["x"] - c["w"] / 2
            assert c["x"] + c["w"] / 2 <= p["x"] + p["w"] / 2 + 0.02
            assert p["z"] - p["d"] / 2 - 0.02 <= c["z"] - c["d"] / 2
            assert c["z"] + c["d"] / 2 <= p["z"] + p["d"] / 2 + 0.02

    def test_warehouse_nodes_are_not_demo(self, tree):
        assert all(not n["demo"] for n in tree["nodes"] if n["site_id"] in {s["id"] for s in SITES})


class TestFactories:
    def test_factories_are_demo_data(self, tree):
        factory_nodes = [n for n in tree["nodes"] if n["kind"] == "factory" or n["site_id"] in ("sz", "wro", "tij", "sz2", "sz3", "wro2", "tij2")]
        assert factory_nodes and all(n["demo"] for n in factory_nodes)
        assert "DEMO" in tree["demo_notice"]

    def test_factories_make_all_five_real_categories(self, tree):
        made = {c for n in tree["nodes"] if n["kind"] == "factory" for c in n["categories"]}
        assert made == set(CATEGORIES) == {i["category"] for i in mock_data.inventory_items}

    def test_production_lines_carry_their_real_skus(self, tree):
        lines = [n for n in tree["nodes"] if n["cls"] == "production_line"]
        assert lines
        for line in lines:
            category = line["categories"][0]
            expected = sorted(i["sku"] for i in mock_data.inventory_items if i["category"] == category)
            assert sorted(s["sku"] for s in line["skus"]) == expected

    def test_every_cell_has_a_known_equipment_class(self, tree):
        for node in tree["nodes"]:
            if node["level"] == "cell" and node["site_id"] in ("sz", "wro", "tij"):
                assert node["cls"] in CLASSES

    def test_enterprise_file_validation(self):
        good = load_enterprise()
        bad = good.model_dump()
        bad["factories"][0]["areas"][0]["lines"][0]["cells"][0]["cls"] = "flux_capacitor"
        with pytest.raises(ValidationError):
            EnterpriseDoc(**bad)

    def test_enterprise_file_must_cover_all_categories(self):
        data = load_enterprise().model_dump()
        data["factories"] = [f for f in data["factories"] if f["id"] != "tij"]  # Actuators only there
        with pytest.raises(ValidationError):
            EnterpriseDoc(**data)


class TestHierarchyEndpoint:
    def test_get_hierarchy(self, client):
        response = client.get("/api/twin/hierarchy")
        assert response.status_code == 200
        data = response.json()
        assert data["enterprise"]["name"] == "Catalyst Components"
        assert data["levels"] == ["enterprise", "site", "area", "line", "cell"]
        assert Hierarchy(**data)
        assert len(data["nodes"]) > 100

    def test_hierarchy_matches_builder(self, client):
        assert client.get("/api/twin/hierarchy").json()["nodes"] == Hierarchy(**build_hierarchy(mock_data.inventory_items)).model_dump(mode="json")["nodes"]
