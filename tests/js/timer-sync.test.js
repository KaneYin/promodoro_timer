// Two browsers (separate storage, independent clocks) against a fake versioned server.
import test from "node:test";
import assert from "node:assert/strict";
import { PomodoroTimer } from "../../app/static/js/timer.js";
import { TimerSync, deviceIdFor, sharedJson } from "../../app/static/js/timer-sync.js";
import { MemoryStorage } from "./storage.js";

function world() {
  let serverNow = Date.parse("2026-11-11T15:00:00Z");
  const records = new Map(); // userId -> {version, state}
  let online = true;
  const server = {
    get(userId) {
      if (!online) return Promise.reject(Object.assign(Error("offline"), { status: 0 }));
      const r = records.get(userId);
      return Promise.resolve({ user_id: userId, version: r?.version ?? 0, state: r?.state ?? null, server_time_ms: serverNow });
    },
    put(userId, base, state) {
      if (!online) return Promise.reject(Object.assign(Error("offline"), { status: 0 }));
      const r = records.get(userId);
      if ((r?.version ?? 0) !== base) return Promise.reject(Object.assign(Error("conflict"), { status: 409 }));
      const next = { version: base + 1, state: JSON.parse(JSON.stringify(state)) };
      records.set(userId, next);
      return Promise.resolve({ user_id: userId, version: next.version, state: next.state, server_time_ms: serverNow });
    },
  };
  const sessions = { a: [], b: [] };
  const browser = (name, skewMs = 0, user = 1) => {
    const storage = new MemoryStorage();
    let offset = 0;
    const clock = () => serverNow + skewMs;
    const timer = new PomodoroTimer({ storage, now: () => clock() + offset, focusMs: 60000, breakMs: 10000,
      deviceId: deviceIdFor(storage), persistCompletedSession: (s) => sessions[name].push(s) });
    const state = { user };
    const sync = new TimerSync({ timer, storage, getUserId: () => timer.snapshot().userId ?? state.user,
      fetchState: server.get, saveState: server.put, onOffset: (ms) => { offset = ms; }, clock });
    return { timer, sync, storage, state };
  };
  return { server, records, sessions, browser, advance: (ms) => { serverNow += ms; }, setOnline: (v) => { online = v; } };
}

test("start on one device appears on the other, and the other can pause it", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  assert.equal(w.records.get(1).version, 1);

  assert.equal(await tablet.sync.pull(), true);
  w.advance(20000); mac.timer.tick(); tablet.timer.tick();
  assert.equal(tablet.timer.snapshot().state, "FOCUSING");
  assert.equal(tablet.timer.remainingMs(), mac.timer.remainingMs());

  tablet.timer.pause();
  await tablet.sync.pushIfChanged();
  await mac.sync.pull();
  w.advance(30000); mac.timer.tick();
  assert.equal(mac.timer.snapshot().state, "PAUSED");
  assert.equal(mac.timer.remainingMs(), 40000);
});

test("unchanged timers do not write, and a pull of a known version changes nothing", async () => {
  const w = world();
  const mac = w.browser("a");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await mac.sync.pushIfChanged();
  assert.equal(w.records.get(1).version, 1);
  assert.equal(await mac.sync.pull(), false);
});

test("a stale device loses the race and adopts the newer state", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();                // v1: focusing (mac)
  await tablet.sync.pull();
  mac.timer.pause();
  await mac.sync.pushIfChanged();                // v2: paused (mac); tablet has not seen it
  tablet.timer.reset();                          // tablet acts on stale state
  await tablet.sync.pushIfChanged();             // 409 -> pulls v2
  assert.equal(w.records.get(1).version, 2);
  assert.equal(tablet.timer.snapshot().state, "PAUSED");
  assert.equal(sharedJson(tablet.timer.sharedState()), sharedJson(w.records.get(1).state));
});

test("a fast clock on one device is corrected with the server time", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b", +7000);   // tablet clock 7 s ahead
  await tablet.sync.pull();                      // samples the offset (no state yet)
  assert.equal(tablet.sync.offsetMs, -7000);
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await tablet.sync.pull();
  w.advance(10000);
  assert.equal(tablet.timer.remainingMs(), mac.timer.remainingMs());
});

test("only the device that ran the session records it, even when both see the deadline", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await tablet.sync.pull();
  for (let i = 0; i < 13; i++) { w.advance(5000); mac.timer.tick(); tablet.timer.tick(); }
  await mac.sync.pushIfChanged(); await tablet.sync.pushIfChanged();
  assert.equal(mac.timer.snapshot().state, "BREAK");
  assert.equal(tablet.timer.snapshot().state, "BREAK");
  assert.deepEqual([w.sessions.a.length, w.sessions.b.length], [1, 0]);
});

test("offline changes are kept locally and pushed after the retry delay", async () => {
  const w = world();
  const mac = w.browser("a");
  await mac.sync.pull();
  w.setOnline(false);
  mac.timer.start(1);
  await mac.sync.pushIfChanged();                // fails, backs off
  w.setOnline(true);
  await mac.sync.pushIfChanged();                // still inside the retry delay
  assert.equal(w.records.has(1), false);
  w.advance(5000);
  await mac.sync.pushIfChanged();
  assert.equal(w.records.get(1).version, 1);
  assert.equal(w.records.get(1).state.state, "FOCUSING");
});

test("following another user replaces an idle timer with that user's shared state", async () => {
  const w = world();
  const ruiping = w.browser("a", 0, 2), tablet = w.browser("b", 0, 1);
  ruiping.timer.start(2);
  await ruiping.sync.pushIfChanged();
  await tablet.sync.pull();                      // user 1 has nothing shared
  assert.equal(tablet.timer.snapshot().state, "IDLE");
  tablet.state.user = 2;                         // selector switched while idle
  assert.equal(await tablet.sync.pull(), true);
  assert.equal(tablet.timer.snapshot().state, "FOCUSING");
  assert.equal(tablet.timer.snapshot().userId, 2);
});

test("device ids are stable per browser profile", () => {
  const storage = new MemoryStorage();
  assert.equal(deviceIdFor(storage), deviceIdFor(storage));
  assert.notEqual(deviceIdFor(storage), deviceIdFor(new MemoryStorage()));
});

test("a mirror never publishes automatic phase changes", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await tablet.sync.pull();
  for (let i = 0; i < 13; i++) { w.advance(5000); tablet.timer.tick(); }   // only the tablet runs
  assert.equal(tablet.timer.snapshot().state, "BREAK");
  await tablet.sync.pushIfChanged();
  assert.equal(w.records.get(1).version, 1);                                // still the mac's FOCUSING
  mac.timer.tick();                                                          // throttled mac finally runs
  assert.equal(w.sessions.a.length, 1);
});

test("skipping the break on a mirror saves a session the lagging controller never saw", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await tablet.sync.pull();
  for (let i = 0; i < 13; i++) { w.advance(5000); tablet.timer.tick(); }   // mac tab throttled
  tablet.timer.reset();                                                     // "Skip break" on the tablet
  await tablet.sync.pushIfChanged();
  assert.equal(w.sessions.b.length, 1);
  assert.equal(w.sessions.b[0].focus_seconds, 60);
  await mac.sync.pull();                                                    // mac adopts IDLE without completing
  assert.equal(mac.timer.snapshot().state, "IDLE");
  assert.equal(w.sessions.a.length, 0);                                     // saved exactly once, by the tablet
});

test("a mirror's unsaved completion is dropped once the controller reports on that session", async () => {
  const w = world();
  const mac = w.browser("a"), tablet = w.browser("b");
  mac.timer.start(1);
  await mac.sync.pushIfChanged();
  await tablet.sync.pull();
  for (let i = 0; i < 13; i++) { w.advance(5000); tablet.timer.tick(); mac.timer.tick(); }
  await mac.sync.pushIfChanged();                                           // mac saved it and pushed BREAK
  await tablet.sync.pull();
  w.advance(10000); tablet.timer.tick();
  tablet.timer.start(1);                                                    // next session on the tablet
  assert.equal(w.sessions.a.length, 1);
  assert.equal(w.sessions.b.length, 0);                                     // no second copy
});
