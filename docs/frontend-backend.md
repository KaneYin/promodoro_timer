# Frontend ↔ Backend Interaction

The frontend is static ES modules in `app/static/` with no build step. FastAPI serves it at `/`, and the JSON API lives under `/api` on the same origin, so there is no CORS setup.

## Files

| File | Responsibility |
|---|---|
| `index.html`, `css/style.css` | Single page: header, timer, stats, leaderboards |
| `js/timer.js` | Timer state machine. No DOM, no network. |
| `js/timer-sync.js` | Shared timer: pulls/pushes the user's timer state, clock offset. No DOM. |
| `js/screen-lock.js` | Screen lock detection via Idle Detection API (`screenState`); auto-pauses when locked, auto-resumes when unlocked |
| `js/notifications.js`, `notification-worker.js` | Opt-in silent completion notifications and notification clicks; no offline caching |
| `js/api.js` | `fetch` wrappers, `ApiError`, and the offline outbox for completed sessions |
| `js/leaderboard.js` | Leaderboard panel (tabs, period, order, rendering) |
| `js/focus-chart.js` | Shared grouped bar chart, fixed user colors, recorded-period menu and accessible data table |
| `js/focus-rhythm.js` | Focus personality badge, tooltip and Details pie breakdown |
| `js/focus-quality.js` | Focus quality summaries, Details quality block and per-session interruption list |
| `js/app.js` | Wires everything together, user selector, stats, polling |
| `js/util.js` | Formatting, UUID, timezone-safe "today" |

Dev shortcut: `/?focus=10&break=5` makes the phases 10 s and 5 s. The server still applies its own minimum target (`FOCUS_MIN_TARGET_SECONDS`, default 60), so lower that env var to test saving with short sessions.

## Timer

State machine:

```
IDLE --start--> FOCUSING <--pause/resume--> PAUSED
                  |
                  | target reached
                  v
              session handed to the outbox
                  |
                  v
                BREAK --time up or "Skip break"--> IDLE

reset: FOCUSING / PAUSED / BREAK --> IDLE   (no session is produced)

Count-up: IDLE -> FOCUSING <-> PAUSED -> COMPLETED (durable stop boundary) -> IDLE
         Two-hour cap also completes and saves automatically; there is no break.
```

Time is derived from `Date.now()` and persisted fields, never from counting `setInterval` ticks:

```
elapsed   = accumulatedMs + (segmentStartMs ? now - segmentStartMs : 0)
remaining = targetMs - elapsed
```

- **Pause** banks the running segment into `accumulatedMs` and clears `segmentStartMs`.
- **Resume** sets `segmentStartMs = now`.
- **Screen lock auto-pause / resume**: The browser reads physical screen lock status via the Idle Detection API (`screenState` in `IdleDetector`). When the OS locks the screen (`screenState === "locked"`), active focus sessions in both Pomodoro and Count-up modes are automatically paused so locked screen time is not accumulated. When unlocked (`screenState === "unlocked"`), the session resumes automatically. In Count-up mode, Stop & save continues to be available while paused by lock, and saving accurately excludes all locked screen duration. Manual user pauses are preserved and will not be auto-resumed on screen unlock.
- `setInterval(250 ms)` only redraws. Background tabs may throttle it, and `visibilitychange` recomputes on return.
- **Completion time** is `segmentStart + remaining-at-segment-start`, not "now". Before evaluating that deadline, focus checks its last durable running checkpoint (written at most once every five seconds). A gap of at least 75 seconds pauses at the checkpoint so unobserved focus is excluded. The user presses Resume to start another segment. Detected screen locks still resume on unlock. Breaks continue against the wall clock.
- Pomodoro's `focus_seconds` equals the target. Count-up uses actual elapsed whole seconds (1..7200), with target 7200. Both contribute duration to their active intervals in America/Chicago, while session counts use the completion date.
- Manual count-up stops persist a COMPLETED boundary before the outbox write so retries retain exactly the same duration and completion time.
- The session keeps the `user_id` of whoever pressed Start. The user selector is locked during FOCUSING/PAUSED.

### localStorage keys

| Key | Content |
|---|---|
| `focusTracker.userId` | Selected user |
| `focusTracker.timer.v1` | Timer state (phase, session id, started-at, accumulated ms, segment start) |
| `focusTracker.pending.v2.<uuid>` | One completed session not yet accepted by the server |
| `focusTracker.rejected.v2.<uuid>` | One permanently refused session, including the reason |
| `focusTracker.notifications.v1` | Explicit opt-in for silent notifications |
| `focusTracker.deliveredNotifications.v1` | Recent notification tags for best-effort replay deduplication |
| `focusTracker.deviceId.v1` | Random id of this browser profile, used as the shared timer's `controllerId` |
| `focusTracker.timerSync.v1` | Last shared timer seen: user id, server version and its canonical JSON |

A `storage` event listener follows changes from other tabs. Web Locks serialize timer controls and completion where supported. If both tabs replay completion, the server deduplicates by UUID. The old `pendingSessions.v1` and `rejectedSessions.v1` arrays migrate on first read; records are written before the old arrays are deleted. Per-record keys prevent an upload removing one session from overwriting another tab's new enqueue.

## Shared timer (across browsers and devices)

The timer is derived from a few timestamps, so sharing the timer means sharing those fields. Each user has one record on the server (`timer_states`, see [API](api.md#shared-timer)). All of that user's browsers follow it.

- **Fields:** `state`, `mode`, `userId`, `sessionId`, `startedAtMs`, `targetMs`, `accumulatedMs`, `segmentStartMs`, `completedAtMs`, `pausedByLock`, `activeSegments`, `controllerId` (`SHARED_FIELDS` in `timer.js`). `lastRunningAtMs` stays local: it says whether *this page* was running.
- **Pull:** on load (before the page reconciles its own possibly old timer), again once users are known, every 2 s while visible, on visibility recovery, on user switch and before every button action (bounded to 1.5 s so a slow network never blocks a press). A version this browser has not seen replaces the local timer; the local checkpoint restarts, so time before it is not "missed".
- **Push:** after actions and on the 250 ms tick, when the shared fields differ from the last version seen, and only from the controller. Mirrors never publish automatic phase changes (Focus → Break → Ready), so a throttled background controller still runs and saves its own completion instead of adopting a Break from a mirror. The request carries `base_version`; a `409` means another device acted first, so its state is pulled and wins. Network errors keep the local state and retry after 5 s.
- **Controller:** the browser that performed the last user action (Start, Pause, Resume, Reset, Stop & save, mode change). Only it auto-pauses for missed execution (75 s gap) or a detected screen lock, and only it writes the completed session to its outbox. Mirrors follow phase changes, show the completion notice ("recorded by the device that ran this session") and restart their own checkpoint after sleeping. A completion a mirror saw is kept locally (`pendingCompletion`); if you then press a button there before any newer state arrives (e.g. Skip break while the Mac tab is throttled), that device saves it as it takes control. The payload comes only from shared fields, so a copy the old controller also saved is identical and the server de-duplicates it. Any newer state from another device drops it. This keeps a sleeping wall tablet or a locked second Mac from pausing a session, and saves each session exactly once.
- **Clock:** every response includes `server_time_ms`. The offset from the sample with the lowest round trip is added to `Date.now()`, so all browsers count down against the server's clock.
- **Users:** a browser follows `timer.userId` while a session runs, otherwise the selected user. Switching users while idle adopts that user's shared timer (and locks the selector if it is running).
- **Standalone:** a `PomodoroTimer` without `deviceId` (tests, older pages) behaves as before.

## Completing a session (outbox flow)

```mermaid
sequenceDiagram
    participant T as timer.js
    participant O as outbox (localStorage)
    participant A as app.js
    participant S as FastAPI

    T->>O: enqueueSession(session) [synchronous]
    T->>T: save state = BREAK (Pomodoro) or IDLE (count-up)
    T-->>A: "focus-completed"
    A->>S: POST /api/focus-sessions (via flushPending)
    alt 200
        S-->>A: {id, saved: true}
        A->>O: remove session
        A->>S: GET stats + leaderboards
    else network error / timeout / 5xx
        A->>O: keep session, retry later
    else 4xx (409, 422, 404)
        A->>O: move to rejected list
    end
```

Order matters: the outbox write happens **before** advancing to Break/Ready. Count-up manual stop first freezes its timestamp in recoverable COMPLETED state. A crash replays the same payload and session id, and `enqueueSession` and the server both de-duplicate by id.

Retry triggers: right after completion, every 60 s, on the browser `online` event, on tab becoming visible, and on page load. Concurrent flushes share one in-flight run.

## Data the page loads

| UI element | Request |
|---|---|
| User dropdown | `GET /api/users` |
| Connection pill | `GET /api/health` every 30 s |
| Shared timer | `GET /api/timer-state?user_id=` on load, every 2 s while visible, before each button action; `PUT /api/timer-state/{user_id}` after a change |
| Sessions today / This week | `GET /api/focus-sessions?user_id=&start_date=…&end_date=today` (count, per-session interruptions, continuous stretches) |
| Focus today & quality | `GET /api/leaderboards?metric=focus&period=day&date=today` (duration and `quality`) |
| Focus this week & quality | `GET /api/leaderboards?metric=focus&period=week` (the user's entry duration and `quality`) |
| Screen time today and last sync | `GET /api/leaderboards?metric=screen&period=day` (the user's entry) |
| Leaderboard panel | `GET /api/leaderboards?metric=…&period=…&order=…` |
| Shared Focus chart | `GET /api/focus-stats?period=…&date=…` (always both users; no user filter) |
| Chart history options | `GET /api/focus-stats/dates` (dates touched by active intervals and legacy estimates across both users) |
| Focus personality & quality Details | `entries[].rhythm` and `entries[].quality` from the leaderboard response; shares the chart's period/history selection |

Statistics and leaderboards refresh every 60 s, on tab visibility recovery, and after a session sync. Health is also checked every 30 s. A failed initial user request is retried after a successful health check until the list loads.
The shared chart follows the same refresh triggers, preserving its own selected date/period. Switching the personal user does not alter the comparison chart. It uses SVG with adjacent bars, tooltip/selection details, stable colors by user id and an expandable table. Offline transitions invalidate in-flight chart requests and clear prior totals.

The chart starts on the current day without requiring a date input. Daily/Weekly/Monthly tabs open the current corresponding period. A dropdown combines Today/This week/This month with only historical periods containing SQL records, deduplicating weeks/months. Current views follow browser-clock midnight on refresh; a selected history period stays fixed. If the optional date-list lookup fails, the chart still renders and displays a retry status.

"Today" is computed in `America/Chicago` with `Intl.DateTimeFormat` (`todayInTimezone`), not in the browser's local zone. The server defines day boundaries in that zone, so a user in another timezone sees the same buckets. The constant `LEADERBOARD_TZ` in `util.js` must match `LEADERBOARD_TZ_NAME` in `app/config.py`.

Frontend HTML has `Cache-Control: no-store`. On startup the server hashes frontend files and serves CSS/JavaScript under `/assets/<content-version>/...`; relative imports retain that prefix throughout the module graph. Static assets, legacy URLs and the notification worker require cache revalidation. Restart after frontend updates and refresh the page so HTML, styles and modules are from the same version. No bundler is required.

Stats count only what the server has. Unsynced sessions appear in the banner, not in the totals.

## Rendering rules (honest data)

| API says | UI shows |
|---|---|
| `data_status: "no_data"` | "No Data" badge, rank `–`, never `0m` |
| `data_status: "stale"` | Duration with a "Stale" badge, rank `–` |
| `data_status: "partial"` | Known duration with a "Partial" badge and date coverage, rank `–` |
| Any non-available screen entry | Notice that missing data is not zero |
| `rank: null` | `–` |
| `order` | Order toggle only on the Screen tab. Switching metric resets to that metric's default order. |

All server strings are inserted with `textContent` (`el()` helper), never `innerHTML`.

## Error handling

| Situation | Behaviour |
|---|---|
| Server unreachable | Pill says Offline. Timer keeps running. Completed sessions wait in the outbox. Leaderboard shows a message instead of old numbers. |
| 4xx on session upload | Session moved to the rejected list, banner shows the count, details in the browser console. |
| Stale responses | Each leaderboard request has a sequence number. Out-of-order replies are dropped. |
| User request fails on an already loaded page | Falls back to the remembered user, then retries after recovery. |

## Known limits (accepted for the MVP)

- Clearing browser data loses unsynced sessions.
- The notification-only worker does not cache pages; opening or reloading while offline is not guaranteed. Already loaded pages keep timing offline.
- Outbox storage is origin-specific: localhost and Tailscale HTTPS queue completed sessions separately. The running timer itself is shared through the server.
- Browsers without Web Locks have best-effort cross-tab timer synchronization.
- Shared timer updates arrive by polling (about 2 s), not push. A device that changed the timer while offline loses to any newer change made elsewhere.
- Sleep time counts as focus time (wall clock). Use Reset if that is wrong.
- Anyone who can open the page can choose either user.

The calm green single-column layout and deep-focus CSS follow the upstream redesign. In focusing, paused and completed states, all secondary sections (including personality details inside Leaderboards) recede; break and idle states restore them. Timer, screen-lock, notification and outbox modules retain upstream behaviour.
