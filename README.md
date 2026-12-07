<div align="center">

# Focus Tracker

**A calm, self-hosted Pomodoro timer for two people, with shared focus leaderboards and ActivityWatch screen-time tracking.**

FastAPI · SQLite · vanilla JavaScript · no accounts · no build step · private over Tailscale

[![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![SQLite](https://img.shields.io/badge/SQLite-storage-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Vanilla JS](https://img.shields.io/badge/JavaScript-no%20build%20step-F7DF1E?logo=javascript&logoColor=black)](app/static/js)
[![ActivityWatch](https://img.shields.io/badge/ActivityWatch-screen%20time-4E7BA4)](https://activitywatch.net/)

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) · [FAQ](#faq) · [Docs](#documentation)

<img src="docs/images/overview.png" alt="Focus Tracker: green single-column design with Pomodoro and Count up modes" width="820" />

<sub>Actual app interface with sample data. The app interface is in English.</sub>

</div>

## What is Focus Tracker?

Focus Tracker is an open-source, self-hosted **Pomodoro and count-up focus timer** built for two people who keep each other accountable. Each person runs focus sessions in the browser. The app records completed sessions in SQLite and ranks both users on **daily, weekly and monthly Focus leaderboards**. An optional agent reads [ActivityWatch](https://activitywatch.net/) on each Mac to add a **Screen Time leaderboard** based on active foreground-window time.

It is for study partners, remote coworkers, couples or friends who want a shared focus timer without a SaaS account, a subscription or sending their data to a third party. The server runs on your own machine and is shared privately over [Tailscale](https://tailscale.com/).

**At a glance**

| | |
|---|---|
| Type | Self-hosted web app (Pomodoro timer + focus/screen-time leaderboard) |
| Users | Two trusted people, no login |
| Backend | Python 3.12+, FastAPI, SQLite |
| Frontend | Static HTML, CSS and ES modules, no framework and no build step |
| Screen time source | ActivityWatch (foreground window ∩ not-AFK), macOS |
| Remote access | Tailscale Serve (tailnet only) |
| Default timer | 25-minute focus / 5-minute break, plus count-up mode up to 2 hours |

## Features

### Timer

- **Calm focus view:** the green single-column design is preserved. Start hides statistics, the chart and leaderboards; Pause keeps this focused view. During a break or after returning to idle, the secondary content returns.

- **Pomodoro timer:** persistent 25-minute focus / 5-minute break timer with pause/resume, reset and recovery from browser suspension.
- **Count-up mode:** Stop & save records actual whole seconds as one session and automatically stops and saves at 2 hours. Only one mode runs at a time for each user.
- **Shared across devices:** each user's timer is shared by all of their browsers through the server. Press **Start** on your Mac and a tablet showing the same user follows within about two seconds; **Pause**, **Resume**, **Reset** or **Stop & save** on either device updates the other. Every browser counts against the server's clock, and the completed session is saved once, by the device you last pressed a button on.
- **Active intervals:** both modes close a segment on **Pause** or a detected screen lock and open a new one on resume. When execution stops for 75 seconds or more, the timer pauses at the last saved checkpoint. After reopening or waking, press **Resume** to continue. Screen-lock detection relies on browser permission and support. Shorter suspensions may go undetected. With several devices, only the device you last pressed a button on (the controller) pauses for its own suspension or screen lock; a second screen that sleeps or locks does not pause your session.
- **Silent notifications:** opt-in browser notifications for focus/break completion. Use **Enable silent notifications** and allow the browser prompt. Unsupported browsers keep an in-page completion message. No audio is played.

### Stats and leaderboards

- **Focus quality:** shows how often sessions are interrupted by pauses, screen locks or prolonged browser suspension, plus average and longest continuous focus stretches from active segments. **Your stats** displays today and this week summaries along with an expandable **Today's sessions** / **This week** list showing each session's interruption count and continuous stretches; **Leaderboards → Details** shows the same quality breakdown for both users in the selected day, week or month. Older sessions without segment records are excluded and disclosed rather than counted as uninterrupted.
- **Focus leaderboards:** local-day history and day/week/month leaderboards, including DST boundaries and competition ranks.
- **Two-user focus chart:** shared bar chart below personal stats splitting active time into hours for the day, days for the week and Monday-aligned weeks for the month. It opens the current period using the browser clock. The history menu lists only periods with recorded sessions. It uses fixed user colors and includes an accessible data table.
- **Focus personality:** a compact icon beside each name in Leaderboards describes the selected day, week or month. Hover over the icon (or focus it with the keyboard) to read its English name. Expand **Details** for a pie chart, each time window’s percentage and duration, active days and Focus quality. **Rules ↗** opens a read-only explanation in a new tab. See [Focus Rhythm](docs/focus-rhythm.md) for the full definitions.
- **Screen Time leaderboard:** ActivityWatch foreground-window time intersected with not-AFK time, with cumulative daily snapshots and historical backfill.
- **Honest coverage:** screen data that is incomplete, stale or missing is displayed but never ranked.

### Reliability

- **Offline-safe outbox:** completed sessions are queued, retried automatically, deduplicated by UUID and stored per record so tabs cannot overwrite each other.
- **Backups:** SQLite initialization, verified online backups and retention.
- **Tested:** automated checks cover Python services/API/agent and JavaScript timer/outbox/controller behavior. Real ActivityWatch accuracy, macOS login startup and two-machine Tailscale access require the manual checks in [testing](docs/testing.md).

## See it in action

The screenshots below show the real frontend with **sample data**, not live personal records. The two example users have different study schedules.

### Start a session without distractions

Press **Start**: the surrounding content fades out, leaving the timer and session controls. The existing green theme, quiet header, dark mode and reduced-motion preference are retained.

<img src="docs/images/focusing.png" alt="Active Pomodoro session in the green focus view, with statistics and leaderboards hidden" width="650" />

### Continue a session on another device

Select the same user in both browsers. Press **Start** in one browser, then **Pause** or **Resume** in the other. This sample shows how the second browser displays the completed focus and the start of the break.

<img src="docs/images/shared-timer.png" alt="Example Pomodoro in the second browser showing the Break timer and a notice that the controlling device recorded the focus session" width="560" />

### Pick a day, week or month

In **Focus comparison**, choose **Daily**, **Weekly** or **Monthly**, then select a current or recorded period from the date menu. Leaderboards and both users’ personality icons follow that selection. The period buttons in Leaderboards also update the chart. The **Your stats** summary keeps showing today and this week.

<img src="docs/images/history.png" alt="Example daily focus chart for November 13, 2026 showing active focus split across hourly intervals" width="560" />

The sample session from 22:20 to 00:10 produces two bars on November 13 (40 minutes at 22:00 and 60 minutes at 23:00). The last 10 minutes appear on November 14.

### Track interruptions and continuous focus

Below **Your stats**, the Focus quality row displays **Interruptions today**, **Avg continuous today**, **Interruptions this week** and **Avg continuous this week**. Expand **Today's sessions** (or switch to **This week**) to inspect how many times each session was interrupted by a pause or screen lock, its average continuous duration and its individual stretches.

<img src="docs/images/focus-quality.png" alt="Example Your stats section showing today and weekly Focus quality averages and Today's sessions expanded with interruption counts and continuous stretches" width="760" />

### A small icon beside each name

On November 13 in this example, Yinkun’s late-night focus makes him a **Night Owl**; Ruiping’s morning focus makes her an **Early Bird**. Both results belong to the selected date.

<img src="docs/images/badges.png" alt="November 13 leaderboard: a Night Owl icon beside Yinkun and an Early Bird icon beside Ruiping, with Details collapsed" width="820" />

### Open Details when you want the breakdown

Select **Weekly** and expand **Details**. In this example, 59.2% of Yinkun’s weekly focus falls in the Early Bird window and 40.8% in Night Owl, while **Focus quality** shows an average of **0.8** interruptions per session and **27m 13s** of continuous focus (`Longest 40m`). Labels use the whole selected period’s focus duration; they are not a vote of its daily labels.

<img src="docs/images/details.png" alt="Weekly leaderboard with Details expanded: Early Bird 59.2%, Night Owl 40.8%, pie chart and Focus quality showing 0.8 interruptions per session and 27m 13s average continuous focus for Yinkun" width="820" />

### Understand the rules

Use **Rules ↗** in the corner of Leaderboards. The separate page lists time windows, minimum data and the selection rule. All times use **America/Chicago**; weeks run Monday–Sunday and months follow the calendar.

| Local time | Personality |
|---|---|
| 02:00–06:00 | 🌌 Before-Dawn Learner |
| 06:00–10:00 | 🐦 Early Bird |
| 10:00–14:00 | ☀️ Midday Focuser |
| 14:00–18:00 | 🌤️ Afternoon Learner |
| 18:00–22:00 | 🌆 Evening Learner |
| 22:00–02:00 | 🦉 Night Owl |

A window needs **at least 50%** of focus time and a lead of **at least 15 percentage points**. Minimum data: daily **25 minutes**; weekly **100 minutes across 3 days**; monthly **300 minutes across 7 days**. With enough data but no dominant window, the result is **🎨 Flexible Focuser**. Less data shows **🔎 Discovering Your Rhythm**; no focus shows **🌱 No Focus Yet**. These describe timing, not how productive someone is.

<details>
<summary>View the Personality Rules page</summary>

<img src="docs/images/rules.png" alt="Personality Rules page with six time windows, daily/weekly/monthly minimums and label selection conditions" width="650" />

</details>

Personal focus totals, charts, rankings and personality details use the intervals when focus was active. For example, focus from 23:50 to 00:10 contributes 10 minutes to each day in America/Chicago. Pauses and breaks are excluded from new records. Older records without intervals use an estimate based on their saved start, end and focus duration. **Details** shows the estimated amount.

## How it works

```mermaid
flowchart LR
    subgraph MacA["Mac A"]
        BA["Browser timer<br/>(outbox)"]
        AWA["ActivityWatch"] --> GA["Screen Time agent"]
    end
    subgraph MacB["Mac B"]
        BB["Browser timer<br/>(outbox)"]
        AWB["ActivityWatch"] --> GB["Screen Time agent"]
    end
    BA -- "focus sessions" --> S["FastAPI server<br/>127.0.0.1:8000"]
    BB -- "focus sessions" --> S
    GA -- "daily usage" --> S
    GB -- "daily usage" --> S
    S <--> DB[("SQLite")]
    S -. "Tailscale Serve" .- BB
```

1. The browser records each interval locally and queues the completed session and its intervals together.
2. FastAPI validates and deduplicates the upload, then writes the session and its intervals in one SQLite transaction.
3. On each Mac, the agent reads ActivityWatch and uploads cumulative daily screen time for that device.
4. The page polls the API for stats, the comparison chart, the selected period’s focus personalities and leaderboards.

## Quick start

Requires Python 3.12+ and [uv](https://docs.astral.sh/uv/). Node.js 22+ is only needed for JavaScript tests.
Run commands from the repository root. **Before the first initialization**, edit display/device names in `database/seed.sql`. After initialization, rename existing rows with SQL `UPDATE`.

```bash
git clone --branch reference/complete-implementation https://github.com/KaneYin/promodoro_timer.git
cd promodoro_timer
uv sync
uv run --no-sync python scripts/init_db.py
uv run --no-sync uvicorn app.main:app --host 127.0.0.1 --port 8000
```

- App: http://127.0.0.1:8000
- Interactive API docs: http://127.0.0.1:8000/docs
- Health: http://127.0.0.1:8000/api/health

Complete a timer session, then confirm the outbox clears and Focus totals update. Cancelled sessions and breaks are excluded. For a faster local check, start the server with `FOCUS_MIN_TARGET_SECONDS=1` and open `/?focus=10&break=5`; restore the normal minimum afterwards.

For open-ended work, select **Count up**, start, then **Stop & save** (also available while paused). Sessions shorter than one second are not saved. Focus totals and session counts update after syncing. **Sessions today** counts sessions completed today in America/Chicago. **Focus today** sums active intervals within the day. Startup automatically migrates existing database rows to `mode="pomodoro"` without deleting history.

Notifications require HTTPS or localhost, browser permission and support for the silent option. They fire when the loaded page processes a completion; closed or suspended pages cannot guarantee an on-time alert. A notification-only service worker supports delivery where available, without adding offline caching or a background timer.

After updating frontend files, restart the server and refresh the page. HTML is not cached, and CSS plus the complete JavaScript module graph use a content-versioned URL prefix, preventing a new page from loading older cached modules.

## Screen Time agent

Install and run ActivityWatch on each Mac first; see [deployment](docs/deployment.md). Copy that Mac's device UUID from the initialization output:

```bash
uv sync --extra agent
export AGENT_DEVICE_ID=15ba172f-e397-4155-8285-6757a75875f1
export AGENT_SERVER_URL=http://127.0.0.1:8000
uv run --no-sync python -m agent.main --once
uv run --no-sync python -m agent.main
```

Use the second seeded UUID on the second Mac and the server's Tailscale HTTPS URL for remote access. One registered device per user. The agent normally re-queries the last seven days; `--once --backfill-days 30` repairs longer outages when ActivityWatch has that history. A failed one-shot sync exits nonzero. Days before tracking began are skipped, not uploaded as zero.

## Configuration and access

Server variables: `FOCUS_DB_PATH`, `FOCUS_BACKUP_DIR`, `FOCUS_BACKUP_KEEP` (14), `FOCUS_MIN_TARGET_SECONDS` (60), `FOCUS_MAX_TARGET_SECONDS` (14400), `CLOCK_SKEW_TOLERANCE_SECONDS` (300), `SCREEN_STALE_AFTER_SECONDS` (1200). All paths default under `data/`, which is ignored by Git. Agent variables and defaults are listed in `agent/config.py`.

The server binds to `127.0.0.1`; use Tailscale Serve for tailnet access. Never use Funnel. There is no authentication: either trusted user can select or submit data as the other. The server shares timer state per user. Each browser keeps its unsynced changes and completed sessions locally, so clearing browser data can lose them. An already loaded page works offline, but a fresh offline page load is not guaranteed. This app measures ActivityWatch non-AFK foreground time, not Apple's Screen Time or verified human attention.

## Checks

```bash
uv sync --extra agent
uv run --no-sync pytest -q
npm test
uv run --no-sync python scripts/backup_db.py --verify
```

`npm test` uses Node's built-in runner and requires no npm install. Tests use temporary databases and mocked ActivityWatch/network responses. See [testing](docs/testing.md) for coverage, reproducible smoke checks and integration limits.

## FAQ

**Is Focus Tracker free and self-hosted?**
Yes. You run the FastAPI server on your own computer. Data stays in a local SQLite file under `data/`, and nothing is sent to a third-party service.

**Can more than two people use it?**
It is designed for two trusted users. Each user is a row in `database/seed.sql` with one registered device. There are no accounts or passwords, so anyone who can reach the server can submit data as either user.

**Does it need ActivityWatch?**
No. The Pomodoro timer, count-up mode, focus chart, focus personality and Focus leaderboards work without it. ActivityWatch and the agent are only needed for the Screen Time leaderboard.

**Is the screen time the same as Apple Screen Time?**
No. It measures ActivityWatch foreground-window time while you are not AFK. Incomplete, stale or missing days are shown but never ranked.

**Can I start on one device and finish on another?**
Yes. All browsers of the same user follow one shared timer, so you can start on the Mac and pause, reset or stop on a tablet (or the other way round). The device you last pressed a button on saves the completed session. Refresh pages that were open before an update so they load the shared-timer code.

**Does it work offline?**
An already loaded page keeps timing offline, and completed sessions wait in a browser outbox until the server is reachable again. A fresh page load while offline is not guaranteed.

**How do two people on different networks connect?**
Keep the server bound to `127.0.0.1` and publish it to your tailnet with Tailscale Serve. Do not use Tailscale Funnel, because the app has no authentication. See [deployment](docs/deployment.md).

**What do labels like "Early Bird" and "Night Owl" mean?**
They describe when focus time happened in the selected day, week or month, using fixed time windows in America/Chicago. They are descriptive labels, not productivity scores. The rules are in [Focus Rhythm](docs/focus-rhythm.md).

**Do I need Node.js or a frontend build?**
No. The frontend is plain HTML, CSS and ES modules served by FastAPI. Node.js 22+ is only used to run the JavaScript tests.

## Documentation

| Path | Purpose |
|---|---|
| `app/routers/`, `app/schemas.py` | HTTP routes and API models |
| `app/services/`, `app/periods.py` | Persistence, validation, aggregation and calendar windows |
| `app/static/` | Browser timer, outbox, statistics and leaderboards |
| `app/static/js/focus-chart.js` | Shared two-user Focus chart, date/period controls and data table |
| `agent/` | Local ActivityWatch collection and HTTP sync |
| `database/`, `scripts/` | Schema, seed, initialization and backup |
| `tests/` | Python and JavaScript regression tests |
| [Product](PRODUCT.md) / [Design rationale](docs/design-rationale.md) | Calm layout, focus view and visual design rationale |
| [Design](docs/design.md) | Goals, invariants, coverage policy and limits |
| [API](docs/api.md) | Endpoint contracts and errors |
| [Database](docs/database.md) | Tables, connection settings and privacy |
| [Frontend](docs/frontend-backend.md) | Timer state, outbox, polling and offline behavior |
| [Focus Rhythm](docs/focus-rhythm.md) | Personality labels, thresholds and attribution |
| [Learning guide](docs/implementation-guide.md) | Suggested implementation order and reference explanations |
| [Deployment](docs/deployment.md) | ActivityWatch, Tailscale, launchd and restore |

## Learn by building it

This repository also works as a hands-on FastAPI + vanilla JavaScript exercise.

- `main` preserves the original TODO scaffold.
- `reference/complete-implementation` contains the working reference, bug fixes, tests and updated documentation.
- Start your own practice branch from `main`. Read [the learning guide](docs/implementation-guide.md) when comparing your implementation with this reference.

```bash
git diff main..reference/complete-implementation -- app/periods.py
git diff main..reference/complete-implementation -- app/services agent/collector.py
```

## Contributing

User-visible feature changes must update **both [English](README.md) and [简体中文](README.zh-CN.md) READMEs** in the same change, including usage steps and screenshots when the UI changes. Use real app captures with example data clearly labeled. See [the project working conventions](AGENTS.md).

Issues and pull requests are welcome. Please run `uv run --no-sync pytest -q` and `npm test` before opening a PR, and read [Design](docs/design.md) for the invariants the app keeps.

<div align="center">

If Focus Tracker helps you and a friend focus, consider giving it a ⭐ so others can find it.

</div>
