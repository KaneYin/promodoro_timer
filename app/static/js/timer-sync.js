// Keeps this browser's timer in step with the user's shared timer on the server.
// No DOM. Network calls are injected so tests can run two "browsers" against a fake server.
//
// Protocol (docs/frontend-backend.md, "Shared timer"):
//  - pull(): GET the user's record. A version this browser has not seen replaces the local
//    timer (the local running checkpoint restarts, so time before is not "missed").
//  - pushIfChanged(): PUT the local shared fields with the last seen version. 409 means another
//    device changed the timer first: its state wins and is pulled instead.
//  - Every response carries the server clock; the offset with the lowest round trip wins, so all
//    browsers count down against the same reference even if their own clocks drift.

import { SHARED_FIELDS } from "./timer.js";
import { uuid } from "./util.js";

const SYNC_KEY = "focusTracker.timerSync.v1";
const DEVICE_KEY = "focusTracker.deviceId.v1";
const PUSH_RETRY_MS = 5_000;
const OFFSET_SAMPLES = 8;

/** Stable random id for this browser profile (per origin). */
export function deviceIdFor(storage) {
  let id = storage.getItem(DEVICE_KEY);
  if (!id) {
    id = uuid();
    storage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/** Canonical JSON of the shared fields, so equal states compare equal. */
export function sharedJson(state) {
  return JSON.stringify(Object.fromEntries(SHARED_FIELDS.map((key) => [key, state?.[key] ?? null])));
}

export class TimerSync {
  /**
   * @param {object} opts
   * @param {import("./timer.js").PomodoroTimer} opts.timer
   * @param {Storage} opts.storage
   * @param {() => number|null} opts.getUserId       whose shared timer this browser follows
   * @param {(userId: number) => Promise<object>} opts.fetchState
   * @param {(userId: number, baseVersion: number, state: object) => Promise<object>} opts.saveState
   * @param {(fn: () => void) => Promise<void>} [opts.runLocked]   same cross-tab lock as controls
   * @param {(offsetMs: number) => void} [opts.onOffset]
   * @param {() => number} [opts.clock]               local wall clock (Date.now)
   */
  constructor({ timer, storage, getUserId, fetchState, saveState, runLocked = async (fn) => fn(), onOffset = () => {}, clock = () => Date.now() }) {
    Object.assign(this, { timer, storage, getUserId, fetchState, saveState, runLocked, onOffset, clock });
    this.offsetMs = 0;
    this.samples = [];
    this.pushing = false;
    this.pushAgain = false;
    this.retryAfter = 0;
  }

  /** Fetch the shared timer and adopt it if it is newer than what this browser last saw. */
  async pull() {
    const userId = this.getUserId();
    if (userId === null || userId === undefined) return false;
    const sent = this.clock();
    const res = await this.fetchState(userId);
    if (!res || res.user_id !== userId || typeof res.version !== "number") return false;
    this.#sampleOffset(res.server_time_ms, sent, this.clock());

    const seen = this.#read();
    if (seen.userId === userId && seen.version === res.version) return false;
    if (res.version === 0 || !res.state) {
      // Nothing shared yet: keep the local timer; the next push creates the record.
      this.#write({ userId, version: 0, shared: null });
      return false;
    }
    // Record what was seen BEFORE applying: applying may advance the phase (e.g. into Break),
    // and that local change must then be pushed on top of this version, not compared to it.
    this.#write({ userId, version: res.version, shared: sharedJson(res.state) });
    await this.runLocked(() => this.timer.applyShared(res.state));
    return true;
  }

  /** Send the local timer if it differs from the last shared version. Safe to call often. */
  async pushIfChanged() {
    if (this.pushing) {
      this.pushAgain = true;
      return;
    }
    const userId = this.getUserId();
    if (userId === null || userId === undefined || this.clock() < this.retryAfter) return;
    // Mirrors never publish automatic phase changes: a lagging controller must still run
    // (and save) its own completion instead of adopting a Break pushed by a mirror.
    if (!this.timer.isController()) return;
    const shared = this.timer.sharedState();
    const json = sharedJson(shared);
    let seen = this.#read();
    if (seen.userId === userId && seen.shared === json) return;

    this.pushing = true;
    try {
      if (seen.userId !== userId) {
        // First contact for this user: learn the current version (and adopt a newer state).
        if (await this.pull()) return;
        seen = this.#read();
        if (seen.userId !== userId) return;
        if (seen.shared === json) return;
      }
      const sent = this.clock();
      const res = await this.saveState(userId, seen.version, shared);
      if (!res || typeof res.version !== "number") throw new Error("Unexpected timer-state response");
      this.#sampleOffset(res.server_time_ms, sent, this.clock());
      this.#write({ userId, version: res.version, shared: json });
      this.retryAfter = 0;
    } catch (err) {
      if (err?.status === 409) {
        await this.pull().catch(() => {});      // another device acted first: its state wins
      } else {
        this.retryAfter = this.clock() + PUSH_RETRY_MS; // offline: keep local state, retry later
      }
    } finally {
      this.pushing = false;
      if (this.pushAgain) {
        this.pushAgain = false;
        void this.pushIfChanged();
      }
    }
  }

  #sampleOffset(serverMs, sentMs, receivedMs) {
    if (!Number.isFinite(serverMs)) return;
    const rtt = receivedMs - sentMs;
    this.samples.push({ rtt, offset: Math.round(serverMs - (sentMs + receivedMs) / 2) });
    if (this.samples.length > OFFSET_SAMPLES) this.samples.shift();
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    if (best.offset !== this.offsetMs) {
      this.offsetMs = best.offset;
      this.onOffset(best.offset);
    }
  }

  #read() {
    try {
      const value = JSON.parse(this.storage.getItem(SYNC_KEY) ?? "null");
      if (value && typeof value.version === "number") return value;
    } catch { /* fall through */ }
    return { userId: null, version: 0, shared: null };
  }

  #write(value) {
    this.storage.setItem(SYNC_KEY, JSON.stringify(value));
  }
}
