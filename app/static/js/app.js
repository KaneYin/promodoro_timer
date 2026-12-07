// Page controller: wires the timer, user selector, personal stats and leaderboards together.

import {
  ApiError,
  enqueueSession,
  flushPending,
  getFocusSessions,
  getHealth,
  getLeaderboard,
  getTimerState,
  getUsers,
  loadPending,
  loadRejected,
  putTimerState,
} from "./api.js";
import { createLeaderboard } from "./leaderboard.js";
import { createFocusChart } from "./focus-chart.js";
import { qualitySummaryValues, renderSessionList } from "./focus-quality.js";
import { PomodoroTimer, State, Mode } from "./timer.js";
import { TimerSync, deviceIdFor } from "./timer-sync.js";
import { SilentNotifications } from "./notifications.js";
import { ScreenLockDetector } from "./screen-lock.js";
import { LEADERBOARD_TZ, el, formatClock, formatDateOnly, formatDuration, periodAnchor, timeAgo, todayInTimezone } from "./util.js";

const USER_KEY = "focusTracker.userId";
const REFRESH_MS = 60_000;
const HEALTH_MS = 30_000;
const TIMER_PULL_MS = 2_000; // how quickly another device's Start/Pause shows up here
const PRE_ACTION_PULL_MS = 1_500; // never let a slow network block a button press
const RING_LENGTH = 2 * Math.PI * 54; // circle r=54 in index.html

const $ = (id) => document.getElementById(id);
const ui = {
  userSelect: $("user-select"),
  connection: $("connection"),
  connectionText: $("connection-text"),
  phase: $("phase"),
  clock: $("clock"),
  ring: $("ring-progress"),
  primary: $("btn-primary"),
  reset: $("btn-reset"),
  stop: $("btn-stop"),
  pomodoroMode: $("mode-pomodoro"),
  countupMode: $("mode-countup"),
  timerMessage: $("timer-message"),
  notifications: $("btn-notifications"),
  notificationStatus: $("notification-status"),
  timerHint: $("timer-hint"),
  syncBanner: $("sync-banner"),
  statCount: $("stat-count"),
  statToday: $("stat-today"),
  statWeek: $("stat-week"),
  statScreen: $("stat-screen"),
  statScreenSync: $("stat-screen-sync"),
  statInterruptionsToday: $("stat-interruptions-today"),
  statInterruptionsTodaySub: $("stat-interruptions-today-sub"),
  statContinuousToday: $("stat-continuous-today"),
  statContinuousTodaySub: $("stat-continuous-today-sub"),
  statInterruptionsWeek: $("stat-interruptions-week"),
  statInterruptionsWeekSub: $("stat-interruptions-week-sub"),
  statContinuousWeek: $("stat-continuous-week"),
  statContinuousWeekSub: $("stat-continuous-week-sub"),
  sessionsPanel: $("sessions-panel"),
  sessionsSummary: $("sessions-summary"),
  sessionsRangeToday: $("sessions-range-today"),
  sessionsRangeWeek: $("sessions-range-week"),
  sessionsRangeLabel: $("sessions-range-label"),
  sessionsList: $("sessions-list"),
};

// Dev shortcut: /?focus=10&break=5 uses 10 s / 5 s phases. The server still enforces its own minimum target.
const query = new URLSearchParams(location.search);
const secondsParam = (name) => {
  const n = Number(query.get(name));
  return Number.isFinite(n) && n > 0 ? n * 1000 : undefined;
};

const app = {
  users: [],
  userId: null,
  usersLoaded: false,
  statsSeq: 0,
  storageError: "",
  sessionsRange: "day",
  todaySessions: null,
  weekSessions: null,
};
const notifications = new SilentNotifications({ storage: localStorage, onChange: renderNotificationControls });
const screenLock = new ScreenLockDetector({
  onLock: () => act(() => timer.pauseByScreenLock()),
  onUnlock: () => act(() => timer.resumeByScreenUnlock()),
});

// --- Timer -------------------------------------------------------------------

// Shared timer: every browser of a user follows one server-side timer (docs/frontend-backend.md).
// The clock offset makes all browsers count against the server's clock.
let clockOffsetMs = 0;
const timer = new PomodoroTimer({
  storage: localStorage,
  now: () => Date.now() + clockOffsetMs,
  focusMs: secondsParam("focus"),
  breakMs: secondsParam("break"),
  persistCompletedSession: enqueueSession, // the timer only calls this on the controlling browser
  autoAdvance: false, // reconcile on boot under the same cross-tab lock as controls
  deviceId: deviceIdFor(localStorage),
});

const rememberedUser = () => Number(localStorage.getItem(USER_KEY)) || null;
const sync = new TimerSync({
  timer,
  storage: localStorage,
  getUserId: () => timer.snapshot().userId ?? app.userId ?? rememberedUser(),
  fetchState: getTimerState,
  saveState: putTimerState,
  runLocked: (fn) => runTimer(fn),
  onOffset: (ms) => { clockOffsetMs = ms; },
});
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);

/** A user action: catch up with other devices first, act, then share the result. */
async function act(action) {
  await within(sync.pull().catch(() => {}), PRE_ACTION_PULL_MS);
  await runTimer(action);
  await sync.pushIfChanged();
}

const PHASE_LABEL = {
  [State.IDLE]: "Ready",
  [State.FOCUSING]: "Focus",
  [State.PAUSED]: "Paused",
  [State.BREAK]: "Break",
  [State.COMPLETED]: "Saving",
};

function renderTimer(snap) {
  const countup = snap.mode === Mode.COUNTUP;
  const text = formatClock(countup ? Math.floor(snap.elapsedMs / 1000) * 1000 : snap.remainingMs);
  const active = snap.state !== State.IDLE;

  ui.phase.textContent = countup && snap.state === State.FOCUSING ? "Count up" : PHASE_LABEL[snap.state] ?? "Ready";
  ui.clock.textContent = text;
  ui.ring.style.strokeDasharray = String(RING_LENGTH);
  ui.ring.style.strokeDashoffset = String(RING_LENGTH * (countup ? 1 - snap.progress : active ? snap.progress : 0));
  document.body.dataset.phase = snap.state.toLowerCase();
  document.title = active ? `${text} · ${PHASE_LABEL[snap.state]} — Focus Tracker` : "Focus Tracker";

  // Primary button: Start / Pause / Resume (disabled during break). Reset: abandon focus or skip break.
  const primary = {
    [State.IDLE]: ["Start", "start"],
    [State.FOCUSING]: ["Pause", "pause"],
    [State.PAUSED]: ["Resume", "resume"],
    [State.BREAK]: ["Break running", "none"],
    [State.COMPLETED]: ["Saving session", "none"],
  }[snap.state];
  ui.primary.textContent = primary[0];
  ui.primary.dataset.action = primary[1];
  ui.primary.disabled = primary[1] === "none";
  ui.reset.disabled = [State.IDLE, State.COMPLETED].includes(snap.state);
  ui.reset.textContent = snap.state === State.BREAK ? "Skip break" : countup ? "Discard" : "Reset";
  ui.stop.hidden = !countup || snap.state === State.IDLE;
  ui.stop.disabled = snap.elapsedMs < 1000 || snap.state === State.COMPLETED;
  for (const [button, mode] of [[ui.pomodoroMode, Mode.POMODORO], [ui.countupMode, Mode.COUNTUP]]) {
    button.disabled = active;
    button.setAttribute("aria-pressed", String(snap.mode === mode));
  }

  // The session belongs to whoever started it, so lock the selector while it is in progress.
  const locked = [State.FOCUSING, State.PAUSED, State.COMPLETED].includes(snap.state);
  ui.userSelect.disabled = locked;
  if (locked && snap.userId && snap.userId !== app.userId) selectUser(snap.userId);

  const hints = {
    [State.IDLE]: "Pick a user and press Start. Cancelled sessions are never counted.",
    [State.FOCUSING]: "Pausing stops the clock. Only a completed session counts.",
    [State.PAUSED]: snap.pausedByLock
      ? "Paused automatically because your screen was locked. Will resume when unlocked."
      : "Paused. Time does not accumulate until you resume.",
    [State.BREAK]: "Breaks are not counted as focus time.",
    [State.COMPLETED]: "Saving this session on your device. Its duration is fixed while storage retries.",
  };
  if (countup) {
    hints[State.IDLE] = "Count up from zero. Stop & save records one session; the limit is 2 hours.";
    hints[State.FOCUSING] = "Pause anytime. Stop & save records elapsed focus time. Automatically saves at 2 hours.";
    hints[State.PAUSED] = snap.pausedByLock
      ? "Paused automatically because your screen was locked. Will resume when unlocked."
      : "Paused. Stop & save keeps your focused time; Discard removes this session.";
  }
  ui.timerHint.textContent = hints[snap.state];
}

ui.primary.addEventListener("click", () => {
  const action = ui.primary.dataset.action;
  if (action === "start") {
    if (app.userId === null) return alert("Select a user first.");
    ui.timerMessage.hidden = true;
    void screenLock.start();
    act(() => timer.start(app.userId));
  } else if (action === "pause") act(() => timer.pause());
  else if (action === "resume") act(() => timer.resume());
});

ui.stop.addEventListener("click", () => act(() => timer.stop()));
for (const [button, mode] of [[ui.pomodoroMode, Mode.POMODORO], [ui.countupMode, Mode.COUNTUP]]) {
  button.addEventListener("click", () => {
    ui.timerMessage.hidden = true;
    void screenLock.start();
    act(() => timer.setMode(mode));
  });
}

function renderNotificationControls() {
  const status = notifications.status();
  ui.notificationStatus.textContent = status.message;
  ui.notifications.textContent = status.enabled ? "Disable notifications" : "Enable silent notifications";
  ui.notifications.disabled = !status.supported || status.permission === "denied";
}

ui.notifications.addEventListener("click", async () => {
  ui.notifications.disabled = true;
  if (notifications.status().enabled) notifications.disable();
  else await notifications.enable();
  renderNotificationControls();
});

function completionMessage(title, body, tag) {
  ui.timerMessage.textContent = `${title}. ${body}`;
  ui.timerMessage.hidden = false;
  void notifications.show(title, body, tag);
}

ui.reset.addEventListener("click", () => {
  const { state } = timer.snapshot();
  if ((state === State.FOCUSING || state === State.PAUSED) && !confirm("Discard this focus session? It will not be counted.")) return;
  act(() => timer.reset());
});

timer.on("change", renderTimer);
timer.on("focus-completed", (session, { recorded = true } = {}) => {
  const title = session.mode === Mode.COUNTUP ? (session.focus_seconds === 7200 ? "2-hour limit reached" : "Count-up session complete") : "Focus complete";
  const body = recorded
    ? `${formatDuration(session.focus_seconds)} recorded and queued for sync.`
    : `${formatDuration(session.focus_seconds)} recorded by the device that ran this session.`;
  completionMessage(title, body, `focus-${session.id}`);
  renderSyncBanner();
  syncAndRefresh();
});
timer.on("break-completed", ({ id }) => completionMessage("Break complete", "Ready for another focus session.", `break-${id}`));

// Web Locks serialize state-changing controls/completions between tabs. The
// per-session outbox remains safe even in browsers without Web Locks.
async function runTimer(action = () => timer.tick()) {
  try {
    const perform = () => { timer.reload(); action(); };
    if (globalThis.navigator?.locks) await navigator.locks.request("focusTracker.timer", perform);
    else perform();
    app.storageError = "";
  } catch (err) {
    app.storageError = `Cannot save timer data on this device: ${err.message}. Free browser storage before continuing.`;
  }
  renderSyncBanner();
}

setInterval(() => runTimer().then(() => sync.pushIfChanged()), 250);
setInterval(() => { if (!document.hidden) sync.pull().catch(() => {}); }, TIMER_PULL_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    if (screenLock.getScreenState() === "unlocked") {
      act(() => timer.resumeByScreenUnlock());
    }
    sync.pull().catch(() => {}).then(() => runTimer());
    refreshAll();
  } else {
    if (screenLock.getScreenState() === "locked") {
      act(() => timer.pauseByScreenLock());
    }
  }
});
// Another tab changed the timer (start/pause/reset): follow it.
window.addEventListener("storage", (e) => {
  if (e.key === "focusTracker.timer.v1") runTimer(() => {});
  if (e.key?.startsWith("focusTracker.pending.") || e.key?.startsWith("focusTracker.rejected.")) renderSyncBanner();
});

// --- Users -------------------------------------------------------------------

function selectUser(id) {
  app.userId = id;
  ui.userSelect.value = String(id);
  localStorage.setItem(USER_KEY, String(id));
}

async function loadUsers() {
  try {
    app.users = await getUsers();
    app.usersLoaded = true;
  } catch {
    if (app.users.length) return; // keep usable remembered users until the retry succeeds
    // Offline at startup: fall back to the remembered user so the timer still works.
    const saved = Number(localStorage.getItem(USER_KEY));
    app.users = saved ? [{ id: saved, display_name: `User ${saved}` }] : [];
  }
  ui.userSelect.replaceChildren(...app.users.map((u) => el("option", { value: u.id }, u.display_name)));

  const saved = Number(localStorage.getItem(USER_KEY));
  const timerUser = timer.snapshot().userId;
  const initial = [timerUser, saved].find((id) => app.users.some((u) => u.id === id)) ?? app.users[0]?.id ?? null;
  if (initial !== null) selectUser(initial);
  renderTimer(timer.snapshot());
}

ui.userSelect.addEventListener("change", () => {
  selectUser(Number(ui.userSelect.value));
  app.todaySessions = null;
  app.weekSessions = null;
  sync.pull().catch(() => {}); // follow the newly selected user's shared timer
  refreshStats();
  leaderboard.refresh();
});

// --- Personal stats ----------------------------------------------------------

const dash = "—";

function applyQualityRow(quality, intEl, intSubEl, contEl, contSubEl) {
  const q = qualitySummaryValues(quality);
  intEl.textContent = q.interruptions;
  intSubEl.textContent = q.interruptionsSub;
  contEl.textContent = q.continuous;
  contSubEl.textContent = q.continuousSub;
}

function syncSessionRangeButtons() {
  ui.sessionsRangeToday.setAttribute("aria-pressed", String(app.sessionsRange === "day"));
  ui.sessionsRangeWeek.setAttribute("aria-pressed", String(app.sessionsRange === "week"));
}

function renderActiveSessions(today) {
  syncSessionRangeButtons();
  const isWeek = app.sessionsRange === "week";
  const sessions = isWeek ? app.weekSessions : app.todaySessions;
  if (!sessions) {
    ui.sessionsSummary.textContent = isWeek ? "This week's sessions" : "Today's sessions";
    ui.sessionsRangeLabel.textContent = "";
    ui.sessionsList.replaceChildren(el("p", { class: "sessions-empty" }, "Loading sessions…"));
    return;
  }
  ui.sessionsSummary.textContent = isWeek
    ? `This week's sessions (${sessions.length})`
    : `Today's sessions (${sessions.length})`;
  const start = isWeek ? periodAnchor(today, "week") : today;
  const first = formatDateOnly(start);
  const last = formatDateOnly(today);
  ui.sessionsRangeLabel.textContent = `${first === last ? first : `${first} – ${last}`}, ${today.slice(0, 4)} · ${LEADERBOARD_TZ}`;
  renderSessionList(ui.sessionsList, sessions, { includeDate: isWeek });
}

async function loadWeekSessions(userId, today, seq) {
  const startDate = periodAnchor(today, "week");
  try {
    const list = await getFocusSessions({ userId, startDate, endDate: today });
    if (userId !== app.userId || seq !== app.statsSeq) return;
    app.weekSessions = list;
    if (app.sessionsRange === "week") renderActiveSessions(today);
  } catch {
    if (userId !== app.userId || seq !== app.statsSeq) return;
    if (app.sessionsRange === "week") {
      ui.sessionsSummary.textContent = "This week's sessions";
      ui.sessionsList.replaceChildren(el("p", { class: "sessions-empty" }, "Could not load sessions."));
    }
  }
}

for (const [button, range] of [[ui.sessionsRangeToday, "day"], [ui.sessionsRangeWeek, "week"]]) {
  button.addEventListener("click", () => {
    if (app.sessionsRange === range) return;
    app.sessionsRange = range;
    const today = todayInTimezone(LEADERBOARD_TZ);
    renderActiveSessions(today);
    if (range === "week" && app.userId !== null && app.weekSessions === null) {
      void loadWeekSessions(app.userId, today, app.statsSeq);
    }
  });
}

ui.sessionsPanel.addEventListener("toggle", () => {
  if (ui.sessionsPanel.open && app.sessionsRange === "week" && app.userId !== null && app.weekSessions === null) {
    void loadWeekSessions(app.userId, todayInTimezone(LEADERBOARD_TZ), app.statsSeq);
  }
});

async function refreshStats() {
  const seq = ++app.statsSeq;
  if (app.userId === null) return;
  const userId = app.userId;
  const today = todayInTimezone(LEADERBOARD_TZ);
  const weekStart = periodAnchor(today, "week");

  const requests = [
    getFocusSessions({ userId, startDate: today, endDate: today }),
    getLeaderboard({ metric: "focus", period: "day", date: today }),
    getLeaderboard({ metric: "focus", period: "week", date: today }),
    getLeaderboard({ metric: "screen", period: "day", date: today }),
  ];
  if (app.sessionsRange === "week") {
    requests.push(getFocusSessions({ userId, startDate: weekStart, endDate: today }));
  }

  const [sessions, focusDay, focusWeek, screenDay, weekSessions] = await Promise.allSettled(requests);
  if (userId !== app.userId || seq !== app.statsSeq) return;

  const mine = (r) => (r.status === "fulfilled" ? r.value.entries.find((e) => e.user_id === userId) : undefined);

  ui.statCount.textContent = sessions.status === "fulfilled" ? String(sessions.value.length) : dash;
  app.todaySessions = sessions.status === "fulfilled" ? sessions.value : null;
  if (app.sessionsRange === "week") {
    app.weekSessions = weekSessions?.status === "fulfilled" ? weekSessions.value : null;
  } else {
    app.weekSessions = null;
  }

  const day = mine(focusDay);
  ui.statToday.textContent = day ? formatDuration(day.duration_seconds) : dash;
  applyQualityRow(
    day?.quality,
    ui.statInterruptionsToday,
    ui.statInterruptionsTodaySub,
    ui.statContinuousToday,
    ui.statContinuousTodaySub,
  );

  const week = mine(focusWeek);
  ui.statWeek.textContent = week ? formatDuration(week.duration_seconds) : dash;
  applyQualityRow(
    week?.quality,
    ui.statInterruptionsWeek,
    ui.statInterruptionsWeekSub,
    ui.statContinuousWeek,
    ui.statContinuousWeekSub,
  );

  if (app.sessionsRange === "day" && sessions.status !== "fulfilled") {
    syncSessionRangeButtons();
    ui.sessionsSummary.textContent = "Today's sessions";
    ui.sessionsRangeLabel.textContent = "";
    ui.sessionsList.replaceChildren(el("p", { class: "sessions-empty" }, "Could not load sessions."));
  } else if (app.sessionsRange === "week" && weekSessions?.status !== "fulfilled") {
    syncSessionRangeButtons();
    ui.sessionsSummary.textContent = "This week's sessions";
    ui.sessionsRangeLabel.textContent = "";
    ui.sessionsList.replaceChildren(el("p", { class: "sessions-empty" }, "Could not load sessions."));
  } else {
    renderActiveSessions(today);
  }

  const screen = mine(screenDay);
  if (!screen || screen.data_status === "no_data") {
    ui.statScreen.textContent = screen ? "No Data" : dash;
    ui.statScreenSync.textContent = screen ? "Agent has not reported today" : "";
  } else {
    ui.statScreen.textContent = formatDuration(screen.duration_seconds);
    ui.statScreenSync.textContent =
      `Last sync ${timeAgo(screen.last_synced_at_utc)}` + (screen.data_status === "stale" ? " (stale)" : "");
  }
}

// --- Server connection + outbox ----------------------------------------------

function renderSyncBanner() {
  const pending = loadPending().length;
  const rejected = loadRejected().length;
  const parts = [];
  if (app.storageError) parts.push(app.storageError);
  if (pending > 0) parts.push(`${pending} completed session${pending === 1 ? "" : "s"} saved on this device, waiting to sync.`);
  if (rejected > 0) parts.push(`${rejected} session${rejected === 1 ? " was" : "s were"} rejected by the server (see browser console).`);
  ui.syncBanner.hidden = parts.length === 0;
  ui.syncBanner.textContent = parts.join(" ");
}

async function checkHealth() {
  try {
    await getHealth();
    setConnection(true);
    return true;
  } catch {
    setConnection(false);
    return false;
  }
}

function setConnection(online) {
  ui.connection.dataset.online = String(online);
  ui.connectionText.textContent = online ? "Connected" : "Offline";
  if (!online) {
    app.statsSeq += 1;
    app.todaySessions = null;
    app.weekSessions = null;
    ui.statCount.textContent = ui.statToday.textContent = ui.statWeek.textContent = ui.statScreen.textContent = dash;
    ui.statScreenSync.textContent = "Server unavailable";
    applyQualityRow(null, ui.statInterruptionsToday, ui.statInterruptionsTodaySub, ui.statContinuousToday, ui.statContinuousTodaySub);
    applyQualityRow(null, ui.statInterruptionsWeek, ui.statInterruptionsWeekSub, ui.statContinuousWeek, ui.statContinuousWeekSub);
    ui.sessionsSummary.textContent = app.sessionsRange === "week" ? "This week's sessions" : "Today's sessions";
    ui.sessionsRangeLabel.textContent = "";
    ui.sessionsList.replaceChildren(el("p", { class: "sessions-empty" }, "Server unavailable."));
    leaderboard.setOffline();
    focusChart.setOffline();
  }
}

async function syncAndRefresh() {
  try {
    if (loadPending().length > 0) await flushPending();
  } catch (err) {
    app.storageError = `Cannot update the local sync queue: ${err.message}`;
  }
  renderSyncBanner();
  refreshStats();
  leaderboard.refresh();
  focusChart.refresh();
}

async function refreshAll() {
  if (await checkHealth()) {
    if (!app.usersLoaded) await loadUsers();
    await syncAndRefresh();
  }
}

window.addEventListener("online", refreshAll);
window.addEventListener("offline", () => setConnection(false));

// --- Boot --------------------------------------------------------------------

const leaderboard = createLeaderboard({
  root: $("leaderboard"),
  getCurrentUserId: () => app.userId,
  onPeriodChange: (period) => focusChart.selectPeriod(period),
});
const focusChart = createFocusChart({
  root: $("focus-chart"),
  onSelectionChange: (selection) => leaderboard.setSelection(selection),
});

(async function init() {
  renderNotificationControls();
  if ((await screenLock.checkPermission()) === "granted") {
    void screenLock.start();
  }
  // Catch up with other devices before this page reconciles its own (possibly old) timer.
  await within(sync.pull().catch(() => {}), 3_000);
  await runTimer();
  renderTimer(timer.snapshot());
  renderSyncBanner();
  await loadUsers();
  // A first visit only knows its user now; pick up that user's shared timer right away.
  await within(sync.pull().catch(() => {}), 3_000);
  await refreshAll();
  setInterval(refreshAll, REFRESH_MS);
  setInterval(checkHealth, HEALTH_MS);
})().catch((err) => {
  console.error(err);
  if (!(err instanceof ApiError)) alert(`Startup error: ${err.message}`);
});
