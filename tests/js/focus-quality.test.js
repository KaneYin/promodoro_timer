import test from "node:test";
import assert from "node:assert/strict";
import {
  formatInterruptionsAvg,
  interruptionCountLabel,
  qualityDetailsBlock,
  qualitySummaryValues,
  renderSessionList,
} from "../../app/static/js/focus-quality.js";
import { createDOM, contents, descendants } from "./dom.js";

function setup() {
  const { document, Element } = createDOM();
  globalThis.document = document;
  globalThis.Node = Element;
  return { document };
}

test("formatInterruptionsAvg and interruptionCountLabel handle null, zero, and rounding", () => {
  assert.equal(formatInterruptionsAvg(null), "—");
  assert.equal(formatInterruptionsAvg(undefined), "—");
  assert.equal(formatInterruptionsAvg(0), "0");
  assert.equal(formatInterruptionsAvg(1), "1");
  assert.equal(formatInterruptionsAvg(2 / 3), "0.7");
  assert.equal(interruptionCountLabel(null), "No segment data");
  assert.equal(interruptionCountLabel(0), "0 interruptions");
  assert.equal(interruptionCountLabel(1), "1 interruption");
  assert.equal(interruptionCountLabel(3), "3 interruptions");
});

test("qualitySummaryValues handles empty, legacy-only, tracked, and mixed quality", () => {
  assert.deepEqual(qualitySummaryValues(null), {
    interruptions: "—",
    interruptionsSub: "",
    continuous: "—",
    continuousSub: "",
  });

  assert.deepEqual(
    qualitySummaryValues({
      tracked_sessions: 0,
      legacy_sessions: 2,
      total_segments: 0,
      total_interruptions: 0,
      tracked_focus_seconds: 0,
      avg_interruptions_per_session: null,
      avg_continuous_seconds: null,
      longest_continuous_seconds: null,
    }),
    {
      interruptions: "—",
      interruptionsSub: "No segment data",
      continuous: "—",
      continuousSub: "2 older omitted",
    },
  );

  assert.deepEqual(
    qualitySummaryValues({
      tracked_sessions: 3,
      legacy_sessions: 1,
      total_segments: 5,
      total_interruptions: 2,
      tracked_focus_seconds: 3750,
      avg_interruptions_per_session: 2 / 3,
      avg_continuous_seconds: 750,
      longest_continuous_seconds: 1500,
    }),
    {
      interruptions: "0.7",
      interruptionsSub: "per session · 2 pauses/locks",
      continuous: "12m 30s",
      continuousSub: "longest 25m · 1 older omitted",
    },
  );
});

test("qualityDetailsBlock renders metrics without list items and handles legacy disclosures", () => {
  setup();
  assert.equal(qualityDetailsBlock({ display_name: "Yinkun" }), null);

  const empty = qualityDetailsBlock({
    display_name: "Yinkun",
    quality: { tracked_sessions: 0, legacy_sessions: 0, total_segments: 0, total_interruptions: 0, tracked_focus_seconds: 0 },
  });
  assert.match(contents(empty), /No completed sessions in this period/);

  const legacyOnly = qualityDetailsBlock({
    display_name: "Yinkun",
    quality: { tracked_sessions: 0, legacy_sessions: 1, total_segments: 0, total_interruptions: 0, tracked_focus_seconds: 0 },
  });
  assert.match(contents(legacyOnly), /No segment data recorded in this period \(1 older session/);

  const tracked = qualityDetailsBlock({
    display_name: "Yinkun",
    quality: {
      tracked_sessions: 2,
      legacy_sessions: 1,
      total_segments: 3,
      total_interruptions: 1,
      tracked_focus_seconds: 2400,
      avg_interruptions_per_session: 0.5,
      avg_continuous_seconds: 800,
      longest_continuous_seconds: 1200,
    },
  });
  assert.equal(descendants(tracked).filter((n) => n.tagName === "li").length, 0);
  const text = contents(tracked);
  assert.match(text, /Focus quality/);
  assert.match(text, /Interruptions \/ session.*0\.5.*1 pause\/lock across 2 sessions/);
  assert.match(text, /Avg continuous focus.*13m 20s.*Longest 20m/);
  assert.match(text, /Excludes 1 older session without segment data/);
});

test("renderSessionList renders uninterrupted, interrupted, cross-midnight, capped, and legacy sessions", () => {
  const { document } = setup();
  const container = document.createElement("div");

  renderSessionList(container, []);
  assert.match(contents(container), /No completed focus sessions/);

  const manySegments = Array.from({ length: 10 }, (_, i) => ({
    started_at_utc: `2026-11-11T15:${String(i).padStart(2, "0")}:00Z`,
    ended_at_utc: `2026-11-11T15:${String(i).padStart(2, "0")}:30Z`,
    duration_seconds: 30,
  }));

  renderSessionList(
    container,
    [
      {
        id: "s1",
        mode: "pomodoro",
        started_at_utc: "2026-11-11T15:00:00Z", // 09:00 CST
        completed_at_utc: "2026-11-11T15:25:00Z", // 09:25 CST
        focus_seconds: 1500,
        segment_count: 1,
        interruption_count: 0,
        avg_segment_seconds: 1500,
        segments: [{ duration_seconds: 1500 }],
      },
      {
        id: "s2",
        mode: "countup",
        started_at_utc: "2026-11-11T05:50:00Z", // Nov 10 23:50 CST
        completed_at_utc: "2026-11-11T06:20:00Z", // Nov 11 00:20 CST
        focus_seconds: 1200,
        segment_count: 2,
        interruption_count: 1,
        avg_segment_seconds: 600,
        segments: [{ duration_seconds: 750 }, { duration_seconds: 450 }],
      },
      {
        id: "s3",
        mode: "countup",
        started_at_utc: "2026-11-11T16:00:00Z",
        completed_at_utc: "2026-11-11T16:20:00Z",
        focus_seconds: 300,
        segment_count: 10,
        interruption_count: 9,
        avg_segment_seconds: 30,
        segments: manySegments,
      },
      {
        id: "s4",
        mode: "pomodoro",
        started_at_utc: "2026-11-11T18:00:00Z",
        completed_at_utc: "2026-11-11T18:25:00Z",
        focus_seconds: 1500,
        segment_count: null,
        interruption_count: null,
        avg_segment_seconds: null,
        segments: null,
      },
    ],
    { includeDate: true },
  );

  const items = descendants(container).filter((n) => n.tagName === "li");
  assert.equal(items.length, 4);

  const first = contents(items[0]);
  assert.match(first, /Nov 11 · 09:00 – 09:25 · Pomodoro/);
  assert.match(first, /25m.*0 interruptions.*avg 25m/);
  assert.doesNotMatch(first, /Continuous stretches/);

  const second = contents(items[1]);
  assert.match(second, /Nov 10 23:50 – Nov 11 00:20 · Count up/);
  assert.match(second, /20m.*1 interruption.*avg 10m/);
  assert.match(second, /Continuous stretches \(2\): 12m 30s · 7m 30s/);

  const third = contents(items[2]);
  assert.match(third, /9 interruptions.*avg 30s/);
  assert.match(third, /Continuous stretches \(10\): .*\(\+2 more\)/);

  const fourth = contents(items[3]);
  assert.match(fourth, /No segment data/);
  assert.match(fourth, /Older session without segment intervals/);
});
