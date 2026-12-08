"""
Tests for task endpoints (tasks created through the UI, kept in memory).
"""
import pytest

from main import API_TASK_ID_START, MAX_API_TASKS


def _create(client, **overrides):
    payload = {"title": "Check stock", "priority": "high", "dueDate": "2025-10-08"}
    payload.update(overrides)
    return client.post("/api/tasks", json=payload)


class TestTasksEndpoints:
    """Test suite for task endpoints."""

    def test_get_tasks_initially_empty(self, client):
        """No API tasks exist before any are created."""
        response = client.get("/api/tasks")
        assert response.status_code == 200
        assert response.json() == []

    def test_create_task(self, client):
        """A valid task is created pending, with an id above the built-in mock tasks."""
        response = _create(client)
        assert response.status_code == 201

        task = response.json()
        assert task["title"] == "Check stock"
        assert task["priority"] == "high"
        assert task["dueDate"] == "2025-10-08"
        assert task["status"] == "pending"
        # Client built-in mock tasks use ids 1-4 and are told apart from API tasks by id
        assert task["id"] >= API_TASK_ID_START

    def test_create_task_defaults_priority_and_strips_title(self, client):
        """Priority defaults to medium and surrounding whitespace is trimmed."""
        response = client.post(
            "/api/tasks", json={"title": "  Reorder  ", "dueDate": "2025-11-01"}
        )
        assert response.status_code == 201
        assert response.json()["title"] == "Reorder"
        assert response.json()["priority"] == "medium"

    def test_get_tasks_newest_first(self, client):
        """Tasks are listed newest first, matching how the UI prepends new tasks."""
        _create(client, title="first")
        _create(client, title="second")

        titles = [t["title"] for t in client.get("/api/tasks").json()]
        assert titles == ["second", "first"]

    def test_toggle_task(self, client):
        """PATCH flips pending <-> completed and returns the updated task."""
        task_id = _create(client).json()["id"]

        response = client.patch(f"/api/tasks/{task_id}")
        assert response.status_code == 200
        assert response.json()["status"] == "completed"

        response = client.patch(f"/api/tasks/{task_id}")
        assert response.json()["status"] == "pending"

    def test_delete_task(self, client):
        """DELETE removes the task."""
        task_id = _create(client).json()["id"]

        response = client.delete(f"/api/tasks/{task_id}")
        assert response.status_code == 204
        assert client.get("/api/tasks").json() == []

    def test_ids_are_not_reused_after_delete(self, client):
        """A new task never reuses the id of a deleted one."""
        first = _create(client, title="a").json()["id"]
        second = _create(client, title="b").json()["id"]
        client.delete(f"/api/tasks/{second}")

        # Deleting the newest task must not free its id for the next one
        third = _create(client, title="c").json()["id"]
        assert third not in (first, second)
        assert third > second

    @pytest.mark.parametrize("method", ["delete", "patch"])
    def test_unknown_task_returns_404(self, client, method):
        """Deleting or toggling an unknown id is a 404 with a detail message."""
        response = getattr(client, method)("/api/tasks/999999")
        assert response.status_code == 404
        assert "not found" in response.json()["detail"].lower()

    @pytest.mark.parametrize(
        "overrides",
        [
            {"title": ""},
            {"title": "   "},
            {"title": "x" * 201},
            {"priority": "urgent"},
            {"dueDate": "10/08/2025"},
            {"dueDate": "2025-02-30"},
            {"dueDate": ""},
        ],
    )
    def test_invalid_input_rejected(self, client, overrides):
        """Blank/oversized titles, unknown priorities and bad dates fail validation."""
        assert _create(client, **overrides).status_code == 422

    def test_missing_fields_rejected(self, client):
        """A body without a title or due date fails validation."""
        assert client.post("/api/tasks", json={"title": "x"}).status_code == 422
        assert client.post("/api/tasks", json={"dueDate": "2025-10-08"}).status_code == 422

    def test_task_limit(self, client):
        """The in-memory list is capped so repeated POSTs cannot grow it forever."""
        for i in range(MAX_API_TASKS):
            assert _create(client, title=f"t{i}").status_code == 201

        response = _create(client, title="one too many")
        assert response.status_code == 400
        assert "limit" in response.json()["detail"].lower()
