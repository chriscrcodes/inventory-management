"""
Tests for report API endpoints (quarterly performance and monthly trends).
"""
import pytest

from main import quarter_label


class TestReportsEndpoints:
    """Test suite for report endpoints."""

    def test_quarterly_structure(self, client):
        """Quarterly report rows have the expected fields and types."""
        response = client.get("/api/reports/quarterly")
        assert response.status_code == 200

        data = response.json()
        assert isinstance(data, list)
        assert len(data) > 0

        for row in data:
            assert row["quarter"].startswith("Q")
            assert isinstance(row["total_orders"], int)
            assert isinstance(row["total_revenue"], (int, float))
            assert isinstance(row["avg_order_value"], (int, float))
            assert 0 <= row["fulfillment_rate"] <= 100

    def test_quarterly_sorted_by_quarter(self, client):
        """Quarterly rows come back in chronological order."""
        data = client.get("/api/reports/quarterly").json()
        quarters = [row["quarter"] for row in data]
        assert quarters == sorted(quarters, key=lambda q: (q.split("-")[1], q[1]))

    def test_monthly_trends_structure(self, client):
        """Monthly trend rows have the expected fields, sorted by month."""
        response = client.get("/api/reports/monthly-trends")
        assert response.status_code == 200

        data = response.json()
        assert len(data) > 0
        for row in data:
            assert len(row["month"]) == 7
            assert isinstance(row["order_count"], int)
            assert isinstance(row["revenue"], (int, float))

        months = [row["month"] for row in data]
        assert months == sorted(months)

    def test_reports_cover_all_orders_unfiltered(self, client):
        """Without filters, both reports account for every order."""
        total_orders = len(client.get("/api/orders").json())
        quarterly = client.get("/api/reports/quarterly").json()
        monthly = client.get("/api/reports/monthly-trends").json()

        assert sum(q["total_orders"] for q in quarterly) == total_orders
        assert sum(m["order_count"] for m in monthly) == total_orders

    def test_reports_filter_by_warehouse(self, client):
        """Warehouse filter limits the reports to that warehouse's orders."""
        orders = client.get("/api/orders?warehouse=Tokyo").json()
        monthly = client.get("/api/reports/monthly-trends?warehouse=Tokyo").json()
        quarterly = client.get("/api/reports/quarterly?warehouse=Tokyo").json()

        assert sum(m["order_count"] for m in monthly) == len(orders)
        assert sum(q["total_orders"] for q in quarterly) == len(orders)

    def test_reports_filter_by_category_and_status(self, client):
        """Category and status filters are applied together, like /api/orders."""
        query = "category=Sensors&status=Delivered"
        orders = client.get(f"/api/orders?{query}").json()
        monthly = client.get(f"/api/reports/monthly-trends?{query}").json()

        assert sum(m["order_count"] for m in monthly) == len(orders)
        revenue = sum(o["total_value"] for o in orders)
        assert abs(sum(m["revenue"] for m in monthly) - revenue) < 0.01

    def test_reports_filter_by_month(self, client):
        """A single-month period yields exactly that month."""
        monthly = client.get("/api/reports/monthly-trends?month=2025-03").json()
        assert [m["month"] for m in monthly] == ["2025-03"]

    def test_reports_filter_by_quarter(self, client):
        """A quarter period yields only that quarter's months and one quarter row."""
        monthly = client.get("/api/reports/monthly-trends?month=Q2-2025").json()
        assert {m["month"] for m in monthly} <= {"2025-04", "2025-05", "2025-06"}

        quarterly = client.get("/api/reports/quarterly?month=Q2-2025").json()
        assert [q["quarter"] for q in quarterly] == ["Q2-2025"]

    def test_reports_all_values_mean_no_filter(self, client):
        """The 'all' value behaves like no filter, as on other endpoints."""
        plain = client.get("/api/reports/monthly-trends").json()
        with_all = client.get(
            "/api/reports/monthly-trends?warehouse=all&category=all&status=all&month=all"
        ).json()
        assert plain == with_all

    def test_reports_no_matches_returns_empty_list(self, client):
        """Filters that match nothing give empty lists, not errors."""
        assert client.get("/api/reports/quarterly?warehouse=Nowhere").json() == []
        assert client.get("/api/reports/monthly-trends?warehouse=Nowhere").json() == []


class TestQuarterLabel:
    """Unit tests for the date-to-quarter helper."""

    @pytest.mark.parametrize(
        "order_date, expected",
        [
            ("2025-01-08T10:19:00", "Q1-2025"),
            ("2025-03-31", "Q1-2025"),
            ("2025-04-01", "Q2-2025"),
            ("2025-12-31T23:59:59", "Q4-2025"),
            # Other years must be grouped, not dropped (old code only knew 2025)
            ("2026-07-15", "Q3-2026"),
        ],
    )
    def test_valid_dates(self, order_date, expected):
        assert quarter_label(order_date) == expected

    @pytest.mark.parametrize("order_date", ["", "garbage", "2025-13-01", "2025-00-10", "20xx-01-01"])
    def test_malformed_dates_return_none(self, order_date):
        assert quarter_label(order_date) is None
