"""
Tests for the Digital Twin warehouse layout derived from real inventory data.
"""
import copy

import pytest

import mock_data
from twin.sites import SITES, build_layout, parse_location, rack_status


def _layout(site):
    return build_layout(site, mock_data.inventory_items)


class TestLayout:
    """Layout is derived from the real location codes."""

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_every_sku_gets_exactly_one_rack(self, site):
        expected = sorted(i["sku"] for i in mock_data.inventory_items if i["warehouse"] == site["name"])
        racks = [r for r in _layout(site)["racks"] if r["kind"] == "sku"]
        assert sorted(r["sku"] for r in racks) == expected

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_rack_positions_are_unique(self, site):
        racks = _layout(site)["racks"]
        keys = [(r["x"], r["z"], r["level"]) for r in racks]
        assert len(keys) == len(set(keys))
        assert len({r["id"] for r in racks}) == len(racks)

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_shared_location_slot_stacks_levels(self, site):
        """SKUs with the same location code share (x, z) and differ in level."""
        racks = {r["sku"]: r for r in _layout(site)["racks"] if r["kind"] == "sku"}
        by_slot = {}
        for item in mock_data.inventory_items:
            if item["warehouse"] == site["name"]:
                by_slot.setdefault(item["location"], []).append(racks[item["sku"]])
        for location, group in by_slot.items():
            assert len({(r["x"], r["z"]) for r in group}) == 1, location
            assert sorted(r["level"] for r in group) == list(range(len(group))), location
        # Different slots never share a floor position
        assert len({(g[0]["x"], g[0]["z"]) for g in by_slot.values()}) == len(by_slot)

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_filler_racks_have_no_sku(self, site):
        fillers = [r for r in _layout(site)["racks"] if r["kind"] == "filler"]
        assert 6 <= len(fillers) <= 8
        assert all(r["sku"] is None and r["status"] == "ok" for r in fillers)

    def test_layout_is_deterministic(self):
        for site in SITES:
            assert _layout(site) == _layout(site)

    @pytest.mark.parametrize("site", SITES, ids=lambda s: s["id"])
    def test_docks_per_site(self, site):
        docks = _layout(site)["docks"]
        assert sum(d["kind"] == "inbound" for d in docks) == 3
        assert sum(d["kind"] == "outbound" for d in docks) == 2

    def test_layout_does_not_change_real_inventory(self):
        before = copy.deepcopy(mock_data.inventory_items)
        for site in SITES:
            _layout(site)
        assert mock_data.inventory_items == before


class TestHelpers:
    @pytest.mark.parametrize(
        "location, expected",
        [("Warehouse A-12", ("A", 12)), ("Warehouse C-02", ("C", 2)), ("nonsense", None), ("", None), (None, None)],
    )
    def test_parse_location(self, location, expected):
        assert parse_location(location) == expected

    @pytest.mark.parametrize(
        "qty, rop, expected",
        [(200, 100, "ok"), (101, 100, "ok"), (100, 100, "low"), (51, 100, "low"), (50, 100, "critical"), (0, 100, "critical")],
    )
    def test_rack_status_thresholds(self, qty, rop, expected):
        assert rack_status(qty, rop) == expected
