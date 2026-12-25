// ─────────────────────────────────────────────────────────────
//  BEGINNER ENGINE — sessions.js
//  Couch-to-Distance session builders: walk/run intervals early,
//  continuous easy running later. Confidence-first language.
//  Pure functions — same inputs → same outputs.
// ─────────────────────────────────────────────────────────────
import { fmtDuration } from "@bronies/engine-core";
import {
  CURRENT_KM_MAP, TARGET_KM_MAP, TIMELINE_MAP,
  WALK_RUN_FRACTION, WALK_RUN_INTERVALS,
} from "./constants.js";

// ── Input parsing ─────────────────────────────────────────────

/** Map the "how far now" bucket to a usable starting km. */
export function parseCurrentKm(currentLongest) {
  return CURRENT_KM_MAP[currentLongest] || 1;
}

/** Map targetDistance field to km. A free-form number overrides the preset. */
export function parseTargetKm(targetDistance, targetDistanceKm) {
  const manual = parseFloat(targetDistanceKm);
  if (!isNaN(manual) && manual > 0) return manual;
  return TARGET_KM_MAP[targetDistance] || 5;
}

/** Map timeline preset to weeks. */
export function parseTimeline(timeline) {
  const m = /^(\d+)w$/.exec(timeline || "");
  if (m) return Math.max(2, Math.min(30, parseInt(m[1], 10)));
  return TIMELINE_MAP[timeline] || 12;
}

// ── Session builders ──────────────────────────────────────────

/**
 * Build a single beginner session.
 *
 * @param {number}  runKm   - target distance for this session (km)
 * @param {number}  pct     - progress through the plan (0→1)
 * @param {number}  ep      - easy pace (seconds/km, beginner-clamped)
 * @param {boolean} isFirst - is this the very first session of the plan?
 * @returns {object} session object
 *
 * Early in the plan (pct < WALK_RUN_FRACTION) sessions are walk/run intervals;
 * later they become continuous easy runs.
 */
export function buildBeginnerSession(runKm, pct, ep, isFirst) {
  const isWalkRun = pct < WALK_RUN_FRACTION;
  const d = Math.round(runKm * 10) / 10;

  if (isWalkRun) {
    const early = pct < WALK_RUN_INTERVALS.early.threshold;
    const runMin  = early ? WALK_RUN_INTERVALS.early.runMin  : WALK_RUN_INTERVALS.late.runMin;
    const walkMin = early ? WALK_RUN_INTERVALS.early.walkMin : WALK_RUN_INTERVALS.late.walkMin;
    // approximate total time including walk overhead (~1.4× the running-only estimate)
    const totalMin = Math.round((d / (ep / 60 / 1000)) / 60 * 1.4);

    return {
      wtype: "easy",
      label: `${d}km Walk/Run`,
      distance: d,
      estMins: Math.round(totalMin),
      summary: `${runMin}min run / ${walkMin}min walk — repeat for ~${d}km · walk any time you need`,
      detail:
        `Warm up: 5min easy walk.\n\n` +
        `Main set: alternate ${runMin}min running and ${walkMin}min walking for ~${d}km.\n` +
        `Don't worry about pace — if you can say short sentences while running, you're going the right speed.\n\n` +
        `Walk whenever you need to. That's not quitting — it's how this works.\n\n` +
        `Cool down: 5min easy walk.\n\n` +
        `✓ Did it? Tick it off. That's a win.`,
      garmin: [
        `WARM UP — Time: 5:00 | Easy walk`,
        `REPEAT until ${d}km covered:`,
        `  RUN  — Time: ${runMin}:00 | Easy jog, conversational`,
        `  WALK — Time: ${walkMin}:00 | Recovery walk`,
        `COOL DOWN — Time: 5:00 | Easy walk`,
      ],
    };
  }

  // Continuous run
  const mins = Math.round((d * ep) / 60);
  return {
    wtype: "easy",
    label: `${d}km Easy Run`,
    distance: d,
    estMins: mins,
    summary: `${d}km easy · est. ${fmtDuration(mins)} · conversational pace`,
    detail:
      `${d}km easy run at a comfortable, conversational pace.\n\n` +
      `If you can't say short sentences, slow down. If it feels too easy, good — that's the point right now.\n\n` +
      (pct > 0.8
        ? `This is one of your goal-distance runs. You've earned it. Trust the training you've put in.\n\n`
        : `Walk for 30–60 seconds any time you need to — this isn't weakness, it's smart training.\n\n`) +
      `Finish line: ${d}km. Every metre counts.`,
    garmin: [
      `Distance: ${d}km | No pace target — run to feel`,
      `Auto Lap every 1km`,
      `Zone 1–2 only — if breathing is hard, slow down`,
    ],
  };
}

/** A plain rest-day session. */
export function restSession() {
  return {
    wtype: "rest", label: "Rest Day", distance: 0, estMins: 0,
    summary: "Complete rest",
    detail: "Full rest. Sleep, eat well, hydrate.",
    garmin: ["No workout today."],
  };
}

/**
 * A day marked "Strength" with no run attached. Uses wtype "rest" with a
 * label containing "Strength" — the same convention the rest of the app
 * already checks for (isStrength = wtype==="rest" && label.includes("Strength")),
 * so badges, filters, and stats pick it up correctly rather than treating
 * it as an ordinary rest day or, worse, a run.
 */
export function strengthSession() {
  return {
    wtype: "rest", label: "Strength Training", distance: 0, estMins: 30,
    summary: "Strength — no run today",
    detail: "🏋 Strength day — bodyweight or gym work, no running. This is real training, not a day off.",
    garmin: ["No running workout today — strength session."],
  };
}

/**
 * Race-day session for a beginner plan anchored to a real event.
 * If the race distance exceeds what training could safely build to
 * (longestTrained × cap), the strategy is explicit run/walk from the gun —
 * the standard, safe way for a beginner to cover a fun-run distance beyond
 * their longest training run, rather than pretending the gap isn't there.
 */
export function buildRaceDaySession(goalKm, ep, raceName, longestTrained) {
  const d = Math.round(goalKm * 10) / 10;
  const mins = Math.round((d * ep) / 60);
  const beyondTraining = longestTrained > 0 && d > longestTrained * 1.1;
  const name = raceName || "Race Day";

  const strategy = beyondTraining
    ? `Your longest training run was ${Math.round(longestTrained*10)/10}km — today is longer, and that's fine. ` +
      `Plan walk breaks from the START, not when you're forced to: run 9min / walk 1min from the gun. ` +
      `Starting the walk breaks early is what gets you to the finish feeling strong instead of surviving.\n\n`
    : `You've run this distance in training — today is just doing it with a crowd and a bib on.\n\n`;

  return {
    wtype: "long",
    label: `🎉 ${name} — ${d}km`,
    distance: d,
    estMins: mins,
    summary: `RACE DAY · ${d}km · start slow, finish smiling`,
    detail:
      `🎉 It's race day: ${name}.\n\n` +
      strategy +
      `Go out SLOWER than feels right — the crowd will drag you out fast, don't let it. ` +
      `First half comfortable, second half is where you pass people.\n\n` +
      `Eat a normal breakfast 90min+ before. Nothing new today — no new shoes, no new food.\n\n` +
      `Cross that line and soak it up. This is what the whole plan was for.`,
    garmin: [
      `Distance: ${d}km | Conversational start`,
      beyondTraining ? `Run 9:00 / Walk 1:00 — repeat from the start` : `Even effort — negative split if it feels good`,
      `Auto Lap every 1km`,
    ],
  };
}
