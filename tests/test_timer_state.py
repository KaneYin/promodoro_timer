"""Shared live timer state: one record per user, optimistic concurrency by version."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.services import timer_state_service

NOW = datetime(2026, 11, 12, 18, tzinfo=UTC)
NOW_MS = int(NOW.timestamp() * 1000)


@pytest.fixture(autouse=True)
def frozen_clock(monkeypatch):
    monkeypatch.setattr(timer_state_service, "utc_now", lambda: NOW)


def running(**overrides):
    return (
        dict(
            state="FOCUSING",
            mode="pomodoro",
            userId=1,
            sessionId=str(uuid4()),
            startedAtMs=NOW_MS - 60_000,
            targetMs=1_500_000,
            accumulatedMs=0,
            segmentStartMs=NOW_MS - 60_000,
            completedAtMs=None,
            pausedByLock=False,
            activeSegments=[],
            controllerId="mac-browser",
        )
        | overrides
    )


def put(client, user_id, base_version, state):
    return client.put(
        f"/api/timer-state/{user_id}", json={"base_version": base_version, "state": state}
    )


def test_unknown_state_is_version_zero_with_server_clock(client):
    data = client.get("/api/timer-state", params={"user_id": 1}).json()
    assert data == {
        "user_id": 1,
        "version": 0,
        "state": None,
        "updated_at_utc": None,
        "server_time_ms": NOW_MS,
    }


def test_put_then_get_round_trips_and_bumps_version(client):
    state = running()
    saved = put(client, 1, 0, state)
    assert saved.status_code == 200
    assert saved.json()["version"] == 1
    assert saved.json()["updated_at_utc"] == "2026-11-12T18:00:00Z"

    data = client.get("/api/timer-state", params={"user_id": 1}).json()
    assert data["version"] == 1
    assert data["state"] == state
    assert data["server_time_ms"] == NOW_MS

    paused = running(state="PAUSED", accumulatedMs=60_000, segmentStartMs=None,
                     sessionId=state["sessionId"], activeSegments=[[NOW_MS - 60_000, NOW_MS]])
    assert put(client, 1, 1, paused).json()["version"] == 2
    assert client.get("/api/timer-state", params={"user_id": 1}).json()["state"] == paused


def test_device_local_fields_are_not_stored(client):
    state = running() | {"lastRunningAtMs": NOW_MS, "somethingElse": 1}
    put(client, 1, 0, state)
    stored = client.get("/api/timer-state", params={"user_id": 1}).json()["state"]
    assert "lastRunningAtMs" not in stored
    assert "somethingElse" not in stored


def test_stale_base_version_is_rejected(client):
    assert put(client, 1, 0, running()).status_code == 200
    stale = put(client, 1, 0, running(state="IDLE", userId=None, sessionId=None))
    assert stale.status_code == 409
    assert stale.json()["code"] == "timer_state_conflict"
    # Nothing was overwritten.
    assert client.get("/api/timer-state", params={"user_id": 1}).json()["version"] == 1


def test_users_have_independent_records(client):
    put(client, 1, 0, running())
    assert client.get("/api/timer-state", params={"user_id": 2}).json()["version"] == 0
    assert put(client, 2, 0, running(userId=2)).json()["version"] == 1


def test_unknown_user_and_mismatched_owner(client):
    assert client.get("/api/timer-state", params={"user_id": 99}).status_code == 404
    assert put(client, 99, 0, running(userId=99)).status_code == 404
    mismatch = put(client, 1, 0, running(userId=2))
    assert mismatch.status_code == 422
    assert mismatch.json()["code"] == "invalid_timer_state"
    # An idle record may have no owner yet (mode picked before Start).
    idle = running(state="IDLE", userId=None, sessionId=None, startedAtMs=None,
                   segmentStartMs=None, targetMs=0)
    assert put(client, 1, 0, idle).status_code == 200


@pytest.mark.parametrize(
    "bad",
    [
        {"state": "RUNNING"},
        {"mode": "stopwatch"},
        {"targetMs": -1},
        {"accumulatedMs": -5},
        {"sessionId": "not-a-uuid"},
        {"controllerId": "x" * 65},
        {"activeSegments": [[1, 2, 3]]},
    ],
)
def test_shape_validation(client, bad):
    assert put(client, 1, 0, running(**bad)).status_code == 422


def test_negative_base_version_is_rejected(client):
    assert put(client, 1, -1, running()).status_code == 422


def test_concurrent_writers_with_same_base_only_one_wins(client):
    def attempt(i):
        return put(client, 1, 0, running(controllerId=f"device-{i}")).status_code

    with ThreadPoolExecutor(max_workers=6) as pool:
        codes = list(pool.map(attempt, range(6)))
    assert codes.count(200) == 1
    assert codes.count(409) == 5
    assert client.get("/api/timer-state", params={"user_id": 1}).json()["version"] == 1
