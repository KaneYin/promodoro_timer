"""Live timer state shared by all of one user's browsers.

The browser timer derives time from timestamps, so sharing the timer is sharing
those few fields. Writes use optimistic concurrency: the client sends the version
it last saw and a stale write is refused (409), so a device that missed a Start or
Pause from another device must pick up the newer state before acting on it.
BEGIN IMMEDIATE serializes the version check with the write.
"""

import json
import sqlite3

from app.errors import ConflictError, InvalidDataError, NotFoundError
from app.schemas import TimerState, TimerStateOut
from app.timeutil import to_utc_iso, utc_now


def _require_user(conn: sqlite3.Connection, user_id: int) -> None:
    if conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone() is None:
        raise NotFoundError(f"User {user_id} does not exist", code="user_not_found")


def _out(user_id: int, row: sqlite3.Row | None) -> TimerStateOut:
    now_ms = int(utc_now().timestamp() * 1000)
    if row is None:
        return TimerStateOut(user_id=user_id, version=0, state=None, updated_at_utc=None, server_time_ms=now_ms)
    return TimerStateOut(
        user_id=user_id,
        version=row["version"],
        state=TimerState.model_validate_json(row["state_json"]),
        updated_at_utc=row["updated_at_utc"],
        server_time_ms=now_ms,
    )


def _row(conn: sqlite3.Connection, user_id: int) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT version, state_json, updated_at_utc FROM timer_states WHERE user_id = ?", (user_id,)
    ).fetchone()


def get_timer_state(conn: sqlite3.Connection, user_id: int) -> TimerStateOut:
    _require_user(conn, user_id)
    return _out(user_id, _row(conn, user_id))


def put_timer_state(conn: sqlite3.Connection, user_id: int, base_version: int, state: TimerState) -> TimerStateOut:
    if state.userId is not None and state.userId != user_id:
        raise InvalidDataError("Timer state belongs to a different user", code="invalid_timer_state")
    conn.execute("BEGIN IMMEDIATE")
    try:
        _require_user(conn, user_id)
        row = _row(conn, user_id)
        current = row["version"] if row else 0
        if base_version != current:
            raise ConflictError(
                f"Timer state changed on another device (version {current}, not {base_version})",
                code="timer_state_conflict",
            )
        state_json = json.dumps(state.model_dump(mode="json"), separators=(",", ":"))
        updated = to_utc_iso(utc_now())
        conn.execute(
            "INSERT INTO timer_states (user_id, version, state_json, updated_at_utc) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, "
            "state_json = excluded.state_json, updated_at_utc = excluded.updated_at_utc",
            (user_id, current + 1, state_json, updated),
        )
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    return _out(user_id, _row(conn, user_id))
