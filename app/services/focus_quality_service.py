"""Focus quality metrics (interruptions and continuous focus duration) from active segments."""

import sqlite3
from datetime import datetime

from app.periods import PeriodWindow
from app.schemas import FocusQuality
from app.services.focus_intervals import scaled_segment_durations
from app.timeutil import to_utc_iso


def get_focus_qualities(
    conn: sqlite3.Connection, window: PeriodWindow
) -> dict[int, FocusQuality]:
    """Aggregate continuity and interruption counts for sessions completed in `window`.

    Legacy sessions without `focus_session_segments` rows are counted separately
    as `legacy_sessions` and never treated as uninterrupted.
    """
    rows = conn.execute(
        """SELECT f.id, f.user_id, f.focus_seconds,
                  s.started_at_utc AS segment_start, s.ended_at_utc AS segment_end
           FROM focus_sessions f
           LEFT JOIN focus_session_segments s ON s.session_id = f.id
           WHERE f.completed_at_utc >= ? AND f.completed_at_utc < ?
           ORDER BY f.id, s.position""",
        (to_utc_iso(window.start_utc), to_utc_iso(window.end_utc)),
    )

    sessions: dict[str, tuple[int, int, list[tuple[datetime, datetime]]]] = {}
    for row in rows:
        entry = sessions.get(row["id"])
        if entry is None:
            entry = (row["user_id"], row["focus_seconds"], [])
            sessions[row["id"]] = entry
        if row["segment_start"] is not None:
            entry[2].append(
                (
                    datetime.fromisoformat(row["segment_start"]),
                    datetime.fromisoformat(row["segment_end"]),
                )
            )

    per_user: dict[int, dict[str, int | float]] = {}
    for user_id, focus_seconds, segments in sessions.values():
        stats = per_user.setdefault(
            user_id,
            {
                "tracked_sessions": 0,
                "legacy_sessions": 0,
                "total_segments": 0,
                "total_interruptions": 0,
                "tracked_focus_seconds": 0,
                "longest": 0.0,
            },
        )
        if not segments:
            stats["legacy_sessions"] += 1
            continue
        durations = scaled_segment_durations(segments, focus_seconds)
        stats["tracked_sessions"] += 1
        stats["total_segments"] += len(segments)
        stats["total_interruptions"] += len(segments) - 1
        stats["tracked_focus_seconds"] += focus_seconds
        stats["longest"] = max(float(stats["longest"]), max(durations))

    result: dict[int, FocusQuality] = {}
    for user in conn.execute("SELECT id FROM users ORDER BY id"):
        user_id = user["id"]
        stats = per_user.get(user_id)
        if stats is None:
            result[user_id] = FocusQuality(
                tracked_sessions=0,
                legacy_sessions=0,
                total_segments=0,
                total_interruptions=0,
                tracked_focus_seconds=0,
            )
            continue
        tracked = int(stats["tracked_sessions"])
        total_segments = int(stats["total_segments"])
        total_interruptions = int(stats["total_interruptions"])
        tracked_seconds = int(stats["tracked_focus_seconds"])
        result[user_id] = FocusQuality(
            tracked_sessions=tracked,
            legacy_sessions=int(stats["legacy_sessions"]),
            total_segments=total_segments,
            total_interruptions=total_interruptions,
            tracked_focus_seconds=tracked_seconds,
            avg_interruptions_per_session=(
                total_interruptions / tracked if tracked else None
            ),
            avg_continuous_seconds=(
                tracked_seconds / total_segments if tracked else None
            ),
            longest_continuous_seconds=(
                float(stats["longest"]) if tracked else None
            ),
        )
    return result
