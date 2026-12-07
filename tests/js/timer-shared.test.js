// Shared timer across browsers: two engines with separate storage and one clock.
import test from "node:test";
import assert from "node:assert/strict";
import { PomodoroTimer, Mode, SHARED_FIELDS } from "../../app/static/js/timer.js";
import { MemoryStorage } from "./storage.js";

function pair() {
  let now = Date.parse("2026-11-11T15:00:00Z");
  const sessions = { a: [], b: [] }, completions = { a: [], b: [] };
  const make = (id) => {
    const t = new PomodoroTimer({ storage: new MemoryStorage(), now: () => now, focusMs: 60000, breakMs: 10000,
      deviceId: id, persistCompletedSession: (s) => sessions[id].push(s) });
    t.on("focus-completed", (s, info) => completions[id].push(info));
    return t;
  };
  return { a: make("a"), b: make("b"), sessions, completions, advance: (ms) => { now += ms; } };
}

test("a mirror shows the same countdown and its controls continue the same session", () => {
  const { a, b, advance } = pair();
  a.start(1);
  b.applyShared(a.sharedState());
  advance(15000); a.tick(); b.tick();
  assert.equal(b.snapshot().state, "FOCUSING");
  assert.equal(b.remainingMs(), a.remainingMs());
  assert.equal(b.snapshot().sessionId, a.snapshot().sessionId);

  b.pause();                          // pressed on the tablet
  assert.equal(b.sharedState().controllerId, "b");
  a.applyShared(b.sharedState());
  advance(30000); a.tick();
  assert.equal(a.snapshot().state, "PAUSED");
  assert.equal(a.remainingMs(), 45000);
});

test("shared state carries only exchangeable fields", () => {
  const { a } = pair();
  a.start(1);
  assert.deepEqual(Object.keys(a.sharedState()), [...SHARED_FIELDS]);
  assert.equal("lastRunningAtMs" in a.sharedState(), false);
});

test("a frozen mirror does not pause after a long gap, but a frozen controller does", () => {
  const { a, b, advance } = pair();
  // Long focus target so the gap cannot complete the session.
  a.focusMs = 30 * 60000; b.focusMs = 30 * 60000;
  a.start(1);
  b.applyShared(a.sharedState());
  for (let i = 0; i < 24; i++) { advance(5000); a.tick(); }   // controller alive for 2 min
  b.tick();                                                  // mirror wakes after 2 min frozen
  assert.equal(b.snapshot().state, "FOCUSING");
  assert.equal(b.remainingMs(), a.remainingMs());
  const mirrorShared = b.sharedState();
  b.tick();
  assert.deepEqual(b.sharedState(), mirrorShared);           // nothing new to push

  advance(120000); a.tick();                                 // now the controller was frozen
  assert.equal(a.snapshot().state, "PAUSED");
});

test("completion is recorded once, by the controller only", () => {
  const { a, b, sessions, completions, advance } = pair();
  a.start(1);
  b.applyShared(a.sharedState());
  for (let i = 0; i < 13; i++) { advance(5000); a.tick(); b.tick(); }
  assert.equal(a.snapshot().state, "BREAK");
  assert.equal(b.snapshot().state, "BREAK");
  assert.equal(sessions.a.length, 1);
  assert.equal(sessions.b.length, 0);
  assert.deepEqual(completions, { a: [{ recorded: true }], b: [{ recorded: false }] });
  assert.equal(b.sharedState().controllerId, "a");
});

test("another device's screen lock never pauses the session", () => {
  const { a, b, advance } = pair();
  a.start(1);
  b.applyShared(a.sharedState());
  advance(5000);
  b.pauseByScreenLock();
  assert.equal(b.snapshot().state, "FOCUSING");
  a.pauseByScreenLock();
  assert.equal(a.snapshot().state, "PAUSED");
  b.applyShared(a.sharedState());
  b.resumeByScreenUnlock();                     // not the controller: ignored
  assert.equal(b.snapshot().state, "PAUSED");
  a.resumeByScreenUnlock();
  assert.equal(a.snapshot().state, "FOCUSING");
});

test("count-up stopped on one device is saved there and the other goes idle", () => {
  const { a, b, sessions, advance } = pair();
  a.setMode(Mode.COUNTUP); a.start(1);
  b.applyShared(a.sharedState());
  advance(90000); a.tick(); b.tick();
  b.stop();                                     // pressed on the tablet: tablet becomes controller
  assert.equal(sessions.b.length, 1);
  assert.equal(sessions.b[0].focus_seconds, 90);
  a.applyShared({ ...b.sharedState() });
  assert.equal(a.snapshot().state, "IDLE");
  assert.equal(sessions.a.length, 0);
});

test("applyShared ignores malformed states", () => {
  const { a } = pair();
  a.start(1);
  const before = a.sharedState();
  a.applyShared(null);
  a.applyShared({ state: "RUNNING", mode: "pomodoro" });
  a.applyShared({ state: "IDLE", mode: "stopwatch" });
  assert.deepEqual(a.sharedState(), before);
});

test("standalone timers (no device id) keep the original behaviour", () => {
  let now = Date.parse("2026-11-11T15:00:00Z");
  const sessions = [];
  const t = new PomodoroTimer({ storage: new MemoryStorage(), now: () => now, focusMs: 60000, breakMs: 10000,
    persistCompletedSession: (s) => sessions.push(s) });
  t.start(1);
  t.data.controllerId = "someone-else";
  assert.equal(t.isController(), true);
  now += 120000; t.tick();
  assert.equal(t.snapshot().state, "PAUSED");
});
