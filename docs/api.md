# REST API

Base path `/api`. JSON in, JSON out. Interactive docs from the running server: `/docs`.
There is no authentication in the MVP (access control is Tailscale, see `deployment.md`).

## Conventions

| Item | Rule |
|---|---|
| Instants | UTC, `YYYY-MM-DDTHH:MM:SSZ`. Requests may use any timezone offset. They are normalised to UTC and truncated to whole seconds. Naive timestamps are rejected (422). |
| Dates | `YYYY-MM-DD`. Meaning is "calendar date in `America/Chicago`". |
| IDs | `id` and `device_id` are UUID strings. `user_id` is an integer. |
| Durations | Integer seconds. |

### Error body

```json
{ "detail": "human readable message", "code": "machine_readable_code" }
```

Request-shape errors (wrong type, missing field, bad enum) come from FastAPI with status 422 and `detail` as a list of problems, without `code`.

| Status | Meaning | Codes |
|---|---|---|
| 404 | Referenced user or device does not exist | `user_not_found`, `device_not_found` |
| 409 | Same session id, different content | `session_conflict` |
| 422 | Shape or business-rule violation | `invalid_data` and the more specific codes below |
| 503 | Database connection/query unavailable | `database_unavailable` |

Business-rule 422 codes: `target_out_of_range`, `session_not_completed`, `invalid_time_span`, `time_in_future`, `invalid_date_range`, `usage_too_large`. Unsupported calendar boundaries such as a day ending after year 9999 return `invalid_date_range`.

---

## GET `/api/health`

`200` `{"status": "ok", "database": "connected"}`. Checks access to the users table. Connection and query failures return `503 database_unavailable`.

## GET `/api/users`

`200`
```json
[{"id": 1, "display_name": "Yinkun"}, {"id": 2, "display_name": "Ruiping"}]
```

---

## POST `/api/focus-sessions`

Save one completed session. **Idempotent per `id`.**

Request
```json
{
  "id": "6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11",
  "user_id": 1,
  "mode": "pomodoro",
  "started_at_utc": "2026-11-11T15:00:00Z",
  "completed_at_utc": "2026-11-11T15:25:00Z",
  "focus_seconds": 1500,
  "target_seconds": 1500
}
```

Response `200`
```json
{ "id": "6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11", "saved": true }
```

| Situation | Result |
|---|---|
| New id | Row inserted, `200`, `saved: true` |
| Same id, identical content | No new row, `200`, `saved: true` |
| Same id, different content | `409 session_conflict` |
| Unknown `user_id` | `404 user_not_found` |
| Breaks a business rule | `422` |
| `focus_seconds <= 0`, bad UUID, naive timestamp | `422` (FastAPI) |

`mode` is `pomodoro` (default for legacy requests) or `countup`. For Pomodoro, the target must be within configured bounds and `focus_seconds == target_seconds`. For count-up, `target_seconds` must be exactly 7200 and `focus_seconds` must be 1..7200; stopping before the cap is valid. Exceeding the count-up cap returns `422 focus_out_of_range`.

Both modes require the completion timestamp after the start, a wall-clock span at least `focus_seconds`, and completion no later than the allowed clock skew. Mode is part of immutable session content and participates in retry comparisons.

New clients may send `active_segments`: 1–10000 objects with timezone-aware `started_at_utc` and `ended_at_utc`, preserving fractional seconds. Intervals must be positive, ordered, non-overlapping, and within session boundaries (the discarded completion fraction is allowed). Their combined whole-second duration must equal `focus_seconds`; invalid intervals return 422 with `invalid_active_segments`. Segment content also participates in retry comparisons (409 on change). Omitted/null intervals preserve legacy compatibility. See [Focus Rhythm](focus-rhythm.md).

Example count-up payload: use `mode: "countup"`, `target_seconds: 7200`, `focus_seconds: 600`, and timestamps spanning at least 600 seconds. It adds one completed session and allocates 600 seconds to the local time buckets containing its active intervals.

The browser retries this call until it gets a 2xx or a permanent 4xx, so every rule above must be safe to hit twice.

## GET `/api/focus-sessions`

Completed sessions of one user, newest first.

| Param | Required | Notes |
|---|---|---|
| `user_id` | yes | integer |
| `start_date` | no | inclusive local date |
| `end_date` | no | inclusive local date |

Filtering is by `completed_at_utc` falling inside the local-date range.

Response `200`: array of
```json
{
  "id": "6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11",
  "user_id": 1,
  "started_at_utc": "2026-11-11T15:00:00Z",
  "completed_at_utc": "2026-11-11T15:25:00Z",
  "focus_seconds": 1500,
  "target_seconds": 1500,
  "mode": "pomodoro",
  "segment_count": 2,
  "interruption_count": 1,
  "avg_segment_seconds": 750.0,
  "segments": [
    {
      "started_at_utc": "2026-11-11T15:00:00+00:00",
      "ended_at_utc": "2026-11-11T15:10:00+00:00",
      "duration_seconds": 600.0
    },
    {
      "started_at_utc": "2026-11-11T15:15:00+00:00",
      "ended_at_utc": "2026-11-11T15:30:00+00:00",
      "duration_seconds": 900.0
    }
  ]
}
```
Errors: `404 user_not_found`, `422 invalid_date_range` when `end_date < start_date`.

History entries also include `mode` (`pomodoro` or `countup`). Existing sessions are migrated to Pomodoro on startup. Both modes are summed together in Focus leaderboards. For sessions with stored `focus_session_segments`, `segment_count`, `interruption_count` (`segment_count - 1`), `avg_segment_seconds`, and proportionally scaled `segments` are returned; legacy sessions without segment rows return `null` for all four fields.

---

## Shared timer

One live timer record per user, shared by all of that user's browsers. Field names mirror the browser timer (`app/static/js/timer.js`). Writes use optimistic concurrency.

### GET `/api/timer-state?user_id=1`

Response `200`
```json
{
  "user_id": 1,
  "version": 4,
  "state": {
    "state": "FOCUSING", "mode": "pomodoro", "userId": 1,
    "sessionId": "6f1d2b2e-8d41-4c8e-9c0a-1f7d2f0b9a11",
    "startedAtMs": 1794409200000, "targetMs": 1500000, "accumulatedMs": 0,
    "segmentStartMs": 1794409200000, "completedAtMs": null, "pausedByLock": false,
    "activeSegments": [], "controllerId": "b8f7…"
  },
  "updated_at_utc": "2026-11-27T17:00:00Z",
  "server_time_ms": 1794409260000
}
```

`version: 0` with `state: null` means nothing has been shared yet. `server_time_ms` lets browsers correct their clock offset. Unknown user: `404 user_not_found`.

### PUT `/api/timer-state/{user_id}`

Request
```json
{ "base_version": 4, "state": { "state": "PAUSED", "mode": "pomodoro", "userId": 1, "...": "..." } }
```

| Situation | Result |
|---|---|
| `base_version` equals the stored version (0 if none) | Stored as version + 1, `200` with the new record |
| `base_version` is older | `409 timer_state_conflict`; nothing changes. GET the newer state. |
| `state.userId` set and not equal to the path user | `422 invalid_timer_state` |
| Unknown user | `404 user_not_found` |
| Bad phase/mode, negative times, bad UUID, `controllerId` over 64 chars, more than 10000 segments | `422` (FastAPI) |

Unknown fields (such as the browser's local `lastRunningAtMs`) are ignored and not stored. The record is live state only; completed sessions are still saved through `POST /api/focus-sessions`, by the controlling browser.

## GET `/api/focus-stats`

Shared chart data for **all users**; it does not filter by the selected browser user.

| Param | Required | Notes |
|---|---|---|
| `period` | no | `day` (default), `week`, `month` |
| `date` | no | Local date inside the period; defaults to today in America/Chicago |

The response includes `period`, `period_start`, `period_end_exclusive`, `timezone`, `generated_at_utc`, `bucket_unit` and `attribution: "active_intervals"`, plus:

- `buckets`: ordered objects with `label`, `start_utc`, `end_utc`.
- `series`: ordered by user id, each with `user_id`, `display_name`, `duration_seconds` (one value per bucket), `total_seconds`, `session_count` (completions within the period). Users with no sessions have zero values, not missing series.

Daily charts group by actual UTC hours converted to the leaderboard timezone: 23/24/25 bins depending on DST. Repeated fall-back hours have distinct CDT/CST labels. Weekly charts contain Monday through Sunday. Monthly charts use Monday-aligned weeks clipped at the first/last day of that month.

**Chart attribution:** both modes split recorded focus across the time buckets intersecting each active interval. Legacy records without intervals distribute recorded focus seconds uniformly across the session span. Whole seconds are allocated cumulatively per session, so a bucket gets the same credit when queried alone or as part of a longer period. A chart series adds up to the user's Focus ranking total for the same window.

**Focus Rhythm:** each series additionally contains `rhythm`, computed from active intervals clipped to the requested period. Includes `key`, `label`, `emoji`, `total_seconds`, `active_days`, `minimum_seconds`, `minimum_days`, `estimated_seconds`, and six `windows` (key/label/emoji/time_range/duration_seconds/share). Rhythm totals retain fractional seconds for classification. See [definitions and examples](focus-rhythm.md).

**Focus Quality:** each series (and each `entries[]` item in `GET /api/leaderboards`) also includes `quality` for sessions completed within the requested window (`tracked_sessions`, `legacy_sessions`, `total_segments`, `total_interruptions`, `tracked_focus_seconds`, `avg_interruptions_per_session`, `avg_continuous_seconds`, and `longest_continuous_seconds`). Average/longest fields are `null` when `tracked_sessions == 0`, and legacy sessions without segments are excluded from continuity averages.

The same `rhythm` and `quality` models are included in `GET /api/leaderboards` (`entries[].rhythm`, `entries[].quality`) for the leaderboard's requested `period` and `date`, with both metrics. Both always describe focus time/quality, even when ranking Screen Time. Ranking duration, freshness and eligibility rules are unchanged.

Invalid period/date or unsupported calendar bounds return 422. Database failures return 503. Example: `/api/focus-stats?period=month&date=2026-11-13`.

### GET `/api/focus-stats/dates`

Returns distinct recorded dates for **both users**, newest first. Includes dates touched by active intervals or legacy timing estimates, including any day before a session's completion:

```json
{"timezone": "America/Chicago", "dates": ["2026-11-13", "2026-11-11"]}
```

The list is empty when no sessions have been recorded. Dates are converted with the chart's timezone, including DST. The frontend groups these dates into available weeks/months. Its default current-period option is always present, even with no records. Database failures return 503.

---

## PUT `/api/screen-usage/daily`

Called by the agent. Stores one device's cumulative active seconds for one local day. **A snapshot, not an increment.**

Request
```json
{
  "device_id": "15ba172f-e397-4155-8285-6757a75875f1",
  "usage_date": "2026-11-11",
  "active_seconds": 14220,
  "collected_at_utc": "2026-11-11T23:00:00Z"
}
```

Response `200`
```json
{ "device_id": "15ba172f-...", "usage_date": "2026-11-11", "result": "updated" }
```

| `result` | Meaning |
|---|---|
| `created` | First row for this (device, date). |
| `updated` | An existing row was replaced because `collected_at_utc` is newer. The value may be lower than before. |
| `ignored_stale` | The server already has an equal or newer collection. Nothing changed. Not an error. |

Errors: `404 device_not_found`; `422` for `active_seconds` above 25 h, `usage_date` after today, `collected_at_utc` in the future, or `active_seconds < 0`.

Concurrent decisions are serialized in a writer transaction, so the reported result matches the actual write.

---

## GET `/api/leaderboards`

| Param | Required | Values | Default |
|---|---|---|---|
| `metric` | yes | `focus`, `screen` | |
| `period` | yes | `day`, `week`, `month` | |
| `date` | no | `YYYY-MM-DD` | today in `America/Chicago` |
| `order` | no | `asc`, `desc` | `desc` for focus, `asc` for screen |

The window is the day/week (Monday start)/month containing `date`.

Response `200`
```json
{
  "metric": "screen",
  "period": "week",
  "period_start": "2026-11-09",
  "period_end_exclusive": "2026-11-16",
  "timezone": "America/Chicago",
  "order": "asc",
  "generated_at_utc": "2026-11-11T21:04:10Z",
  "entries": [
    {
      "user_id": 1,
      "display_name": "Yinkun",
      "duration_seconds": 15780,
      "rank": 1,
      "data_status": "available",
      "last_synced_at_utc": "2026-11-11T21:00:02Z",
      "days_with_data": 3,
      "days_expected": 3
    },
    {
      "user_id": 2,
      "display_name": "Ruiping",
      "duration_seconds": null,
      "rank": null,
      "data_status": "no_data",
      "last_synced_at_utc": null,
      "days_with_data": 0,
      "days_expected": 3
    }
  ]
}
```

### Entry fields

| Field | Focus | Screen |
|---|---|---|
| `duration_seconds` | Sum, `0` if no sessions | Sum; `null` when `no_data` |
| `rank` | 1-based; ties share a rank (1, 1, 3) | Same, but only `available` entries are ranked |
| `data_status` | Always `available` | `available`, `partial`, `stale`, `no_data` |
| `last_synced_at_utc` | `null` | Today's row's receipt for current windows, or latest receipt for historical windows; `null` if absent |
| `days_with_data` | `null` | Number of days in the window that have a row |
| `days_expected` | `null` | Number of elapsed dates in the period, including today and excluding future dates |

### Ordering of `entries`
1. Ranked entries, sorted by `duration_seconds` in `order`.
2. `partial` entries, sorted by user id.
3. `stale` entries, sorted by user id.
4. `no_data` entries, sorted by user id.

### Screen data status
- `no_data`: no daily row in the elapsed portion of the window. This is **not zero**.
- `stale`: rows exist, the window contains today, and today's row is absent or either its collection or receipt time is older than `SCREEN_STALE_AFTER_SECONDS` (20 minutes by default).
- `partial`: rows exist and freshness passes, but fewer than `days_expected` dates have records.
- `available`: all elapsed dates have records, and today's data is fresh if the window includes today.

Status precedence is no_data, stale, partial, available. Historical windows are not stale but can be partial. Future-only windows have no_data and zero expected dates. Backfilling yesterday does not refresh today's row. Date coverage does not prove uninterrupted observation within each day; see [design.md](design.md).
