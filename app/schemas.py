"""Pydantic models = the API contract (see docs/api.md).

Only *shape* validation lives here (types, required fields, numeric lower bounds,
timezone-aware timestamps). *Business* validation (does the user exist, is the
duration plausible, ...) belongs to the services.
"""

from datetime import UTC, date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, BaseModel, Field


def _to_utc_seconds(dt: datetime) -> datetime:
    """Normalise to UTC and drop microseconds so that equal instants compare equal.

    This is what makes "identical retry" detection for focus sessions reliable:
    '...T15:00:00Z' and '...T10:00:00-05:00' are the same request.
    """
    return dt.astimezone(UTC).replace(microsecond=0)


UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc_seconds)]

Metric = Literal["focus", "screen"]
Period = Literal["day", "week", "month"]
Order = Literal["asc", "desc"]
DataStatus = Literal["available", "partial", "stale", "no_data"]
FocusMode = Literal["pomodoro", "countup"]


# --- Users -------------------------------------------------------------------
class UserOut(BaseModel):
    id: int
    display_name: str


# --- Health ------------------------------------------------------------------
class HealthOut(BaseModel):
    status: Literal["ok"]
    database: Literal["connected"]


# --- Focus -------------------------------------------------------------------
class FocusSegment(BaseModel):
    # Preserve subsecond precision across pauses; session boundaries remain
    # whole seconds for backwards-compatible retry/history behavior.
    started_at_utc: AwareDatetime
    ended_at_utc: AwareDatetime


class FocusSessionIn(BaseModel):
    id: UUID
    user_id: int
    started_at_utc: UtcDatetime
    completed_at_utc: UtcDatetime
    focus_seconds: int = Field(gt=0)
    target_seconds: int = Field(gt=0)
    mode: FocusMode = "pomodoro"
    active_segments: list[FocusSegment] | None = Field(
        default=None, min_length=1, max_length=10000
    )


class FocusSessionSavedOut(BaseModel):
    id: UUID
    saved: bool


class FocusSegmentOut(BaseModel):
    started_at_utc: str
    ended_at_utc: str
    duration_seconds: float


class FocusSessionOut(BaseModel):
    id: str
    user_id: int
    started_at_utc: str
    completed_at_utc: str
    focus_seconds: int
    target_seconds: int
    mode: FocusMode = "pomodoro"
    segment_count: int | None = None
    interruption_count: int | None = None
    avg_segment_seconds: float | None = None
    segments: list[FocusSegmentOut] | None = None


# --- Screen time -------------------------------------------------------------
class ScreenUsageIn(BaseModel):
    device_id: UUID
    usage_date: date
    active_seconds: int = Field(ge=0)
    collected_at_utc: UtcDatetime


class ScreenUsageSavedOut(BaseModel):
    device_id: UUID
    usage_date: date
    # created        -> first row for this (device, date)
    # updated        -> existing row replaced by a newer collection
    # ignored_stale  -> request is older than what the server already has (not an error)
    result: Literal["created", "updated", "ignored_stale"]


# --- Focus personality (shared by charts and rankings) ------------------------
class FocusRhythmWindow(BaseModel):
    key: str
    label: str
    emoji: str
    time_range: str
    duration_seconds: float
    share: float


class FocusRhythm(BaseModel):
    key: str
    label: str
    emoji: str
    total_seconds: float
    active_days: int
    minimum_seconds: int
    minimum_days: int
    estimated_seconds: float
    windows: list[FocusRhythmWindow]


# --- Focus quality (continuity & interruptions from active segments) ---------
class FocusQuality(BaseModel):
    tracked_sessions: int
    legacy_sessions: int
    total_segments: int
    total_interruptions: int
    tracked_focus_seconds: int
    avg_interruptions_per_session: float | None = None
    avg_continuous_seconds: float | None = None
    longest_continuous_seconds: float | None = None


# --- Leaderboards ------------------------------------------------------------
class LeaderboardEntry(BaseModel):
    user_id: int
    display_name: str
    # None only when data_status == "no_data" (missing data is NOT zero).
    duration_seconds: int | None
    # Only available entries are ranked.
    rank: int | None
    data_status: DataStatus
    # Screen metric only: when the device's data was last received. None for focus.
    last_synced_at_utc: str | None = None
    # Screen metric only: number of days in the period that have a row. None for focus.
    days_with_data: int | None = None
    # Elapsed calendar days in this window, including today but excluding future days.
    days_expected: int | None = None
    # Focus time-of-day personality for this exact leaderboard window.
    rhythm: FocusRhythm | None = None
    # Focus quality (interruptions and continuous stretches) for this window.
    quality: FocusQuality | None = None


class LeaderboardOut(BaseModel):
    metric: Metric
    period: Period
    period_start: date
    period_end_exclusive: date
    timezone: str
    order: Order
    generated_at_utc: str
    entries: list[LeaderboardEntry]


# --- Shared focus chart ------------------------------------------------------
class FocusDatesOut(BaseModel):
    timezone: str
    dates: list[date]


class FocusStatsBucket(BaseModel):
    label: str
    start_utc: str
    end_utc: str


class FocusStatsSeries(BaseModel):
    user_id: int
    display_name: str
    duration_seconds: list[int]
    total_seconds: int
    session_count: int
    rhythm: FocusRhythm | None = None
    quality: FocusQuality | None = None


class FocusStatsOut(BaseModel):
    period: Period
    period_start: date
    period_end_exclusive: date
    timezone: str
    bucket_unit: Literal["hour", "day", "week"]
    attribution: Literal["active_intervals"] = "active_intervals"
    generated_at_utc: str
    buckets: list[FocusStatsBucket]
    series: list[FocusStatsSeries]


# --- Shared live timer ---------------------------------------------------------
# Field names mirror the browser timer state (app/static/js/timer.js) so the
# client can store and apply it without translation. Device-local fields such as
# the running checkpoint (lastRunningAtMs) are deliberately not part of it.
TimerPhase = Literal["IDLE", "FOCUSING", "PAUSED", "COMPLETED", "BREAK"]
EpochMs = Annotated[int, Field(ge=0)]


class TimerState(BaseModel):
    state: TimerPhase
    mode: FocusMode
    userId: int | None = None
    sessionId: UUID | None = None
    startedAtMs: EpochMs | None = None
    targetMs: EpochMs = 0
    accumulatedMs: EpochMs = 0
    segmentStartMs: EpochMs | None = None
    completedAtMs: EpochMs | None = None
    pausedByLock: bool = False
    activeSegments: list[tuple[EpochMs, EpochMs]] | None = Field(default=None, max_length=10000)
    # Browser that performed the last user action; only it auto-pauses and saves the session.
    controllerId: str | None = Field(default=None, max_length=64)


class TimerStateIn(BaseModel):
    base_version: int = Field(ge=0)
    state: TimerState


class TimerStateOut(BaseModel):
    user_id: int
    version: int
    state: TimerState | None
    updated_at_utc: str | None
    # Lets each browser correct for its own clock drift against one reference.
    server_time_ms: int
