"""
Tests for the Digital Twin API endpoints.
"""
import copy

import mock_data
from twin.models import TwinSnapshot


class TestTwinEndpoints:
    """Test suite for /api/twin endpoints."""

    def test_get_sites(self, client):
        response = client.get("/api/twin/sites")
        assert response.status_code == 200

        sites = response.json()
        # The 3 real warehouses first, then the 3 invented demo factories
        assert [s["name"] for s in sites] == [
            "San Francisco", "London", "Tokyo", "Shenzhen", "Wroclaw", "Tijuana",
            "Shenzhen Plant 2", "Shenzhen Test Hub", "Wroclaw Plant 2", "Tijuana Plant 2"]
        assert [s["kind"] for s in sites] == ["warehouse"] * 3 + ["factory"] * 7
        for site in sites:
            assert set(site) == {"id", "name", "lat", "lng", "tz", "kind", "demo", "country", "caps", "truck_group", "categories", "city", "city_name"}
            assert -90 <= site["lat"] <= 90
            assert -180 <= site["lng"] <= 180
            assert set(site["caps"]) == {"port", "airfield"}
            assert site["demo"] == (site["kind"] == "factory")

    def test_snapshot_validates_against_model(self, client):
        data = client.get("/api/twin/snapshot").json()
        snapshot = TwinSnapshot(**data)
        assert len(snapshot.sites) == 3
        # The simulation is pre-rolled, so a first snapshot already has history to show
        assert snapshot.seq > 0
        assert len(snapshot.recent_events) > 0

    def test_snapshot_filter_by_name_and_id(self, client):
        by_name = client.get("/api/twin/snapshot?site=Tokyo").json()
        by_id = client.get("/api/twin/snapshot?site=tyo").json()
        assert [s["id"] for s in by_name["sites"]] == ["tyo"]
        assert by_name == by_id

    def test_snapshot_site_filter_is_case_insensitive(self, client):
        data = client.get("/api/twin/snapshot?site=LONDON").json()
        assert [s["id"] for s in data["sites"]] == ["lon"]

    def test_snapshot_all_is_default(self, client):
        assert client.get("/api/twin/snapshot").json() == client.get("/api/twin/snapshot?site=all").json()

    def test_snapshot_unknown_site(self, client):
        response = client.get("/api/twin/snapshot?site=Atlantis")
        assert response.status_code == 404
        assert "unknown site" in response.json()["detail"].lower()

    def test_snapshot_rack_count_matches_inventory(self, client):
        data = client.get("/api/twin/snapshot").json()
        for site in data["sites"]:
            sku_racks = [r for r in site["layout"]["racks"] if r["kind"] == "sku"]
            real = [i for i in mock_data.inventory_items if i["warehouse"] == site["name"]]
            assert len(sku_racks) == len(real)

    def test_kpis_match_real_orders(self, client):
        data = client.get("/api/twin/snapshot").json()
        for site in data["sites"]:
            orders = [o for o in mock_data.orders if o["warehouse"] == site["name"]]
            kpis = site["kpis"]
            assert kpis["open_orders"] == sum(o["status"] in ("Processing", "Backordered") for o in orders)
            assert kpis["in_transit"] == sum(o["status"] == "Shipped" for o in orders)
            assert 0 <= kpis["utilisation_pct"] <= 100

    def test_low_stock_count_matches_its_own_racks(self, client):
        """The KPI counts live racks that are not ok (live stock may differ from the real stock)."""
        data = client.get("/api/twin/snapshot").json()
        for site in data["sites"]:
            low = sum(1 for r in site["layout"]["racks"] if r["kind"] == "sku" and r["status"] != "ok")
            assert site["kpis"]["low_stock_count"] == low

    def test_snapshot_does_not_change_real_data(self, client):
        before = copy.deepcopy((mock_data.inventory_items, mock_data.orders))
        client.get("/api/twin/snapshot")
        assert (mock_data.inventory_items, mock_data.orders) == before
