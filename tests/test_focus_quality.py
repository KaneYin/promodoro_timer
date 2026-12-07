from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.services import focus_service


def save(
    client,
    user,
    completed,
    seconds=1500,
    mode="pomodoro",
    segments=None,
    started=None,
):
    end = datetime.fromisoformat(completed.replace("Z", "+00:00"))
    body = dict(
        id=str(uuid4()),
        user_id=user,
        mode=mode,
        completed_at_utc=completed,
        started_at_utc=started or (end - timedelta(seconds=seconds)).isoformat(),
        focus_seconds=seconds,
        target_seconds=7200 if mode == "countup" else seconds,
    )
    if segments:
        body["started_at_utc"] = started or segments[0][0]
        body["active_segments"] = [
            dict(started_at_utc=start, ended_at_utc=stop) for start, stop in segments
        ]
    response = client.post("/api/focus-sessions", json=body)
    assert response.status_code == 200, response.text
    return body["id"]


def test_empty_quality_returns_null_averages(client):
    board = client.get("/api/leaderboards?metric=focus&period=day&date=2026-11-11").json()
    stats = client.get("/api/focus-stats?period=day&date=2026-11-11").json()
    expected = {
        "tracked_sessions": 0,
        "legacy_sessions": 0,
        "total_segments": 0,
        "total_interruptions": 0,
        "tracked_focus_seconds": 0,
        "avg_interruptions_per_session": None,
        "avg_continuous_seconds": None,
        "longest_continuous_seconds": None,
    }
    assert all(e["quality"] == expected for e in board["entries"])
    assert all(s["quality"] == expected for s in stats["series"])


def test_session_and_period_quality_from_segments(client):
    # User 1: one uninterrupted Pomodoro (25m) + one 3-segment Count-up (30m)
    id1 = save(
        client,
        1,
        "2026-11-11T15:25:00Z",
        1500,
        "pomodoro",
        segments=[("2026-11-11T15:00:00Z", "2026-11-11T15:25:00Z")],
    )
    id2 = save(
        client,
        1,
        "2026-11-11T17:00:00Z",
        1800,
        "countup",
        segments=[
            ("2026-11-11T16:00:00.200Z", "2026-11-11T16:10:00.400Z"),
            ("2026-11-11T16:15:00.000Z", "2026-11-11T16:30:00.400Z"),
            ("2026-11-11T16:45:00.000Z", "2026-11-11T16:50:00.100Z"),
        ],
    )

    sessions = client.get(
        "/api/focus-sessions?user_id=1&start_date=2026-11-11&end_date=2026-11-11"
    ).json()
    assert [s["id"] for s in sessions] == [id2, id1]

    s2, s1 = sessions
    assert (s1["segment_count"], s1["interruption_count"], s1["avg_segment_seconds"]) == (
        1,
        0,
        1500.0,
    )
    assert len(s1["segments"]) == 1
    assert s1["segments"][0]["duration_seconds"] == pytest.approx(1500.0)

    assert (s2["segment_count"], s2["interruption_count"], s2["avg_segment_seconds"]) == (
        3,
        2,
        600.0,
    )
    assert len(s2["segments"]) == 3
    # Discarded subsecond fraction is scaled proportionally so segment durations sum to focus_seconds.
    assert sum(seg["duration_seconds"] for seg in s2["segments"]) == pytest.approx(1800.0)
    assert s2["segments"][1]["duration_seconds"] == pytest.approx(900.0, abs=1.0)

    board = client.get("/api/leaderboards?metric=focus&period=day&date=2026-11-11").json()
    screen = client.get("/api/leaderboards?metric=screen&period=day&date=2026-11-11").json()
    stats = client.get("/api/focus-stats?period=day&date=2026-11-11").json()

    q1 = next(e["quality"] for e in board["entries"] if e["user_id"] == 1)
    assert q1["tracked_sessions"] == 2
    assert q1["legacy_sessions"] == 0
    assert q1["total_segments"] == 4
    assert q1["total_interruptions"] == 2
    assert q1["tracked_focus_seconds"] == 3300
    assert q1["avg_interruptions_per_session"] == pytest.approx(1.0)
    assert q1["avg_continuous_seconds"] == pytest.approx(825.0)
    assert q1["longest_continuous_seconds"] == pytest.approx(1500.0)

    # Identical across screen tab and focus-stats series; user 2 stays untouched.
    assert next(e["quality"] for e in screen["entries"] if e["user_id"] == 1) == q1
    assert next(s["quality"] for s in stats["series"] if s["user_id"] == 1) == q1
    assert next(e["quality"] for e in board["entries"] if e["user_id"] == 2)["tracked_sessions"] == 0


def test_legacy_sessions_are_not_counted_as_uninterrupted(client):
    legacy_id = save(client, 1, "2026-11-11T14:00:00Z", 1500, "pomodoro", segments=None)

    sessions = client.get("/api/focus-sessions?user_id=1").json()
    assert sessions[0]["id"] == legacy_id
    assert sessions[0]["segment_count"] is None
    assert sessions[0]["interruption_count"] is None
    assert sessions[0]["avg_segment_seconds"] is None
    assert sessions[0]["segments"] is None

    # Only legacy sessions -> quality averages remain None, never fabricated as 0.
    q = client.get("/api/leaderboards?metric=focus&period=day&date=2026-11-11").json()["entries"][0]["quality"]
    assert q == {
        "tracked_sessions": 0,
        "legacy_sessions": 1,
        "total_segments": 0,
        "total_interruptions": 0,
        "tracked_focus_seconds": 0,
        "avg_interruptions_per_session": None,
        "avg_continuous_seconds": None,
        "longest_continuous_seconds": None,
    }

    # Add a tracked 2-segment session -> quality computes from tracked only, preserving legacy_sessions count.
    save(
        client,
        1,
        "2026-11-11T16:00:00Z",
        1200,
        "countup",
        segments=[
            ("2026-11-11T15:00:00Z", "2026-11-11T15:15:00Z"),
            ("2026-11-11T15:40:00Z", "2026-11-11T15:45:00Z"),
        ],
    )
    q = client.get("/api/leaderboards?metric=focus&period=day&date=2026-11-11").json()["entries"][0]["quality"]
    assert q["tracked_sessions"] == 1
    assert q["legacy_sessions"] == 1
    assert q["total_segments"] == 2
    assert q["total_interruptions"] == 1
    assert q["tracked_focus_seconds"] == 1200
    assert q["avg_interruptions_per_session"] == pytest.approx(1.0)
    assert q["avg_continuous_seconds"] == pytest.approx(600.0)
    assert q["longest_continuous_seconds"] == pytest.approx(900.0)


def test_cross_midnight_session_attributes_quality_to_completion_date(client, monkeypatch):
    monkeypatch.setattr(focus_service, "utc_now", lambda: datetime(2026, 12, 2, tzinfo=UTC))
    # Nov 11 23:45 CST (Nov 12 05:45Z) -> pause -> Nov 12 00:10 CST (06:10Z)
    save(
        client,
        1,
        "2026-11-12T06:20:00Z",
        1200,
        "countup",
        segments=[
            ("2026-11-12T05:45:00Z", "2026-11-12T05:55:00Z"),
            ("2026-11-12T06:10:00Z", "2026-11-12T06:20:00Z"),
        ],
    )
    nov11 = client.get("/api/focus-stats?period=day&date=2026-11-11").json()["series"][0]["quality"]
    nov12 = client.get("/api/focus-stats?period=day&date=2026-11-12").json()["series"][0]["quality"]
    week = client.get("/api/focus-stats?period=week&date=2026-11-11").json()["series"][0]["quality"]

    assert nov11["tracked_sessions"] == 0
    assert nov12["tracked_sessions"] == 1
    assert nov12["total_interruptions"] == 1
    assert nov12["avg_continuous_seconds"] == pytest.approx(600.0)
    assert week == nov12


def test_dst_fall_back_boundary_includes_both_repeated_hours_in_quality(client):
    # 2026-11-01 in America/Chicago spans 05:00Z..06:00Z next day (25 hours).
    save(
        client,
        1,
        "2026-11-02T05:30:00Z",  # 23:30 CST on Nov 1
        600,
        "countup",
        segments=[
            ("2026-11-02T05:00:00Z", "2026-11-02T05:05:00Z"),
            ("2026-11-02T05:25:00Z", "2026-11-02T05:30:00Z"),
        ],
    )
    nov1 = client.get("/api/focus-stats?period=day&date=2026-11-01").json()["series"][0]["quality"]
    assert nov1["tracked_sessions"] == 1
    assert nov1["total_interruptions"] == 1
    assert nov1["avg_continuous_seconds"] == pytest.approx(300.0)
