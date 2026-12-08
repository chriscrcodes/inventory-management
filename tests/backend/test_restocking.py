"""
Tests for restocking API endpoints (demand forecast cost data and submitted orders).
"""
import pytest


def _forecasts(client):
    return {f["item_sku"]: f for f in client.get("/api/demand").json()}


class TestRestockingEndpoints:
    """Test suite for restocking-order endpoints."""

    def test_demand_forecast_has_cost_fields(self, client):
        """Forecast records expose unit cost, supplier and lead time."""
        data = client.get("/api/demand").json()
        assert len(data) > 0

        for forecast in data:
            assert isinstance(forecast["unit_cost"], (int, float))
            assert forecast["unit_cost"] > 0
            assert isinstance(forecast["supplier_name"], str)
            assert isinstance(forecast["lead_time_days"], int)
            assert forecast["lead_time_days"] > 0

    def test_get_restocking_orders_initially_empty(self, client):
        """No orders exist before any are submitted."""
        response = client.get("/api/restocking-orders")
        assert response.status_code == 200
        assert response.json() == []

    def test_create_restocking_order(self, client):
        """A valid order returns 201 with server-computed totals."""
        forecasts = _forecasts(client)
        sku = "WDG-001"
        payload = {"budget": 10000, "items": [{"sku": sku, "quantity": 100}]}

        response = client.post("/api/restocking-orders", json=payload)
        assert response.status_code == 201

        order = response.json()
        expected_total = round(100 * forecasts[sku]["unit_cost"], 2)
        assert order["total_cost"] == expected_total
        assert order["status"] == "Submitted"
        assert order["lead_time_days"] == forecasts[sku]["lead_time_days"]
        assert len(order["lines"]) == 1
        assert order["lines"][0]["line_total"] == expected_total
        assert "T" in order["submitted_date"]
        assert len(order["expected_delivery_date"]) == 10

    def test_order_lead_time_is_longest_line(self, client):
        """Order lead time is the maximum across its lines."""
        forecasts = _forecasts(client)
        skus = ["FLT-405", "MTR-304"]
        payload = {
            "budget": 100000,
            "items": [{"sku": s, "quantity": 10} for s in skus],
        }

        order = client.post("/api/restocking-orders", json=payload).json()
        assert order["lead_time_days"] == max(forecasts[s]["lead_time_days"] for s in skus)

    def test_order_ignores_client_supplied_prices(self, client):
        """Prices come from server data even if the client sends its own."""
        forecasts = _forecasts(client)
        payload = {
            "budget": 10000,
            "items": [{"sku": "GSK-203", "quantity": 10, "unit_cost": 0.01}],
        }

        order = client.post("/api/restocking-orders", json=payload).json()
        assert order["lines"][0]["unit_cost"] == forecasts["GSK-203"]["unit_cost"]

    def test_create_order_over_budget(self, client):
        """An order exceeding the budget is rejected."""
        payload = {"budget": 1, "items": [{"sku": "MTR-304", "quantity": 10}]}
        response = client.post("/api/restocking-orders", json=payload)
        assert response.status_code == 400
        assert "budget" in response.json()["detail"].lower()

    def test_create_order_empty_items(self, client):
        """An order with no items is rejected."""
        response = client.post("/api/restocking-orders", json={"budget": 1000, "items": []})
        assert response.status_code == 400

    def test_create_order_unknown_sku(self, client):
        """An unknown SKU is rejected."""
        payload = {"budget": 1000, "items": [{"sku": "NOPE-000", "quantity": 1}]}
        response = client.post("/api/restocking-orders", json=payload)
        assert response.status_code == 400
        assert "unknown sku" in response.json()["detail"].lower()

    @pytest.mark.parametrize("quantity", [0, -5])
    def test_create_order_invalid_quantity(self, client, quantity):
        """Zero or negative quantities are rejected."""
        payload = {"budget": 1000, "items": [{"sku": "FLT-405", "quantity": quantity}]}
        response = client.post("/api/restocking-orders", json=payload)
        assert response.status_code == 400

    def test_create_order_missing_fields(self, client):
        """A malformed body fails Pydantic validation."""
        response = client.post("/api/restocking-orders", json={"items": []})
        assert response.status_code == 422

    def test_get_restocking_orders_newest_first(self, client):
        """Submitted orders are listed newest first."""
        for sku in ["FLT-405", "GSK-203"]:
            client.post(
                "/api/restocking-orders",
                json={"budget": 10000, "items": [{"sku": sku, "quantity": 5}]},
            )

        data = client.get("/api/restocking-orders").json()
        assert [o["lines"][0]["sku"] for o in data] == ["GSK-203", "FLT-405"]
        assert data[0]["id"] != data[1]["id"]
