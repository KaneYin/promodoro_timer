import { el, formatDurationExact, formatTimeRange } from "./util.js";

export function formatInterruptionsAvg(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return String(Math.round(value * 10) / 10);
}

export function interruptionCountLabel(count) {
  if (count === null || count === undefined) return "No segment data";
  return count === 1 ? "1 interruption" : `${count} interruptions`;
}

export function qualitySummaryValues(quality) {
  if (!quality) {
    return {
      interruptions: "—",
      interruptionsSub: "",
      continuous: "—",
      continuousSub: "",
    };
  }
  if (!quality.tracked_sessions) {
    return {
      interruptions: "—",
      interruptionsSub: quality.legacy_sessions > 0 ? "No segment data" : "",
      continuous: "—",
      continuousSub: quality.legacy_sessions > 0 ? `${quality.legacy_sessions} older omitted` : "",
    };
  }
  const pauses = quality.total_interruptions === 1 ? "1 pause/lock" : `${quality.total_interruptions} pauses/locks`;
  const longest = `longest ${formatDurationExact(quality.longest_continuous_seconds)}`;
  return {
    interruptions: formatInterruptionsAvg(quality.avg_interruptions_per_session),
    interruptionsSub: `per session · ${pauses}`,
    continuous: formatDurationExact(quality.avg_continuous_seconds),
    continuousSub: quality.legacy_sessions > 0 ? `${longest} · ${quality.legacy_sessions} older omitted` : longest,
  };
}

/** Focus quality subsection inside Leaderboards -> Details (no <li> elements). */
export function qualityDetailsBlock(entry) {
  const quality = entry?.quality;
  if (!quality) return null;
  const legacyNote = quality.legacy_sessions > 0
    ? `older ${quality.legacy_sessions === 1 ? "session" : "sessions"} without segment data`
    : "";

  if (!quality.tracked_sessions) {
    return el("div", { class: "quality-details" },
      el("div", { class: "quality-details-title" }, "Focus quality"),
      el("p", { class: "personality-note" },
        quality.legacy_sessions > 0
          ? `No segment data recorded in this period (${quality.legacy_sessions} ${legacyNote}).`
          : "No completed sessions in this period."),
    );
  }

  const pauses = quality.total_interruptions === 1 ? "1 pause/lock" : `${quality.total_interruptions} pauses/locks`;
  const sessions = quality.tracked_sessions === 1 ? "1 session" : `${quality.tracked_sessions} sessions`;
  return el("div", { class: "quality-details" },
    el("div", { class: "quality-details-title" }, "Focus quality"),
    el("dl", { class: "quality-metrics" },
      el("div", { class: "quality-metric" },
        el("dt", {}, "Interruptions / session"),
        el("dd", {}, formatInterruptionsAvg(quality.avg_interruptions_per_session)),
        el("small", {}, `${pauses} across ${sessions}`),
      ),
      el("div", { class: "quality-metric" },
        el("dt", {}, "Avg continuous focus"),
        el("dd", {}, formatDurationExact(quality.avg_continuous_seconds)),
        el("small", {}, `Longest ${formatDurationExact(quality.longest_continuous_seconds)}`),
      ),
    ),
    quality.legacy_sessions > 0
      ? el("p", { class: "personality-note" }, `Excludes ${quality.legacy_sessions} ${legacyNote}.`)
      : null,
  );
}

/** Render per-session interruption counts and continuous segment stretches. */
export function renderSessionList(container, sessions, { includeDate = false } = {}) {
  if (!sessions || sessions.length === 0) {
    container.replaceChildren(el("p", { class: "sessions-empty" }, "No completed focus sessions in this range."));
    return;
  }

  const items = sessions.map((session) => {
    const timeSpan = formatTimeRange(session.started_at_utc, session.completed_at_utc, { includeDate });
    const modeLabel = session.mode === "countup" ? "Count up" : "Pomodoro";
    const metaLabel = timeSpan ? `${timeSpan} · ${modeLabel}` : modeLabel;
    const hasSegments = session.interruption_count !== null && session.interruption_count !== undefined;

    let segmentsLine = null;
    if (Array.isArray(session.segments) && session.segments.length > 1) {
      const labels = session.segments.map((seg) => formatDurationExact(seg.duration_seconds));
      const fullText = labels.join(" · ");
      const visible = labels.length > 8 ? `${labels.slice(0, 8).join(" · ")} … (+${labels.length - 8} more)` : fullText;
      segmentsLine = el("div", { class: "session-segments", title: `Continuous stretches: ${fullText}` },
        `Continuous stretches (${session.segments.length}): ${visible}`);
    } else if (!hasSegments) {
      segmentsLine = el("div", { class: "session-segments" }, "Older session without segment intervals.");
    }

    return el("li", { class: "session-item" },
      el("div", { class: "session-row" },
        el("span", { class: "session-meta" }, metaLabel),
        el("div", { class: "session-metrics" },
          el("strong", { class: "session-duration" }, formatDurationExact(session.focus_seconds)),
          hasSegments
            ? [
                el("span", { class: "session-badge", dataset: { interrupted: String(session.interruption_count > 0) } },
                  interruptionCountLabel(session.interruption_count)),
                el("span", { class: "session-avg" }, `avg ${formatDurationExact(session.avg_segment_seconds)}`),
              ]
            : el("span", { class: "session-avg" }, "No segment data"),
        ),
      ),
      segmentsLine,
    );
  });

  container.replaceChildren(el("ul", { class: "sessions-items" }, ...items));
}
