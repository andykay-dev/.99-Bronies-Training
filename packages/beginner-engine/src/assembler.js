// ─────────────────────────────────────────────────────────────
//  BEGINNER ENGINE — assembler.js
//  generateBeginnerPlan(profile, feedbackMap?) → Week[]
//
//  Couch-to-Distance progression, grounded in:
//   - Frandsen/Nielsen et al. 2025, Br J Sports Med (5,205 runners, 87
//     countries): the strongest predictor of overuse injury was a single
//     session exceeding ~10% of the runner's longest run in the trailing
//     30 days — NOT week-to-week volume change, which showed no
//     significant relationship in that study. So EVERY active day is
//     ramped by capping it against its own longest session so far, not
//     by a flat weekly-total percentage.
//   - ACSM guidance: novices start at 2–3 run days/week.
//   - Standard "add a day" coaching practice: a newly-added day starts
//     short (~half the established/"hero" day) and builds its own
//     history from there — it does not inherit the hero day's distance.
//
//  Walk/run early → continuous later, recovery every 3rd week,
//  goal-distance targeted in the final two weeks (but never at the cost
//  of breaching the single-session cap on any day — see below).
//  Pure function — same inputs → same outputs (given same date).
// ─────────────────────────────────────────────────────────────
import {
  derivePaces, dateFromAnchor, todaySydney, DAYS,
} from "@bronies/engine-core";
import {
  SESSION_RATIOS, BEGINNER_PACE,
  SINGLE_SESSION_CAP_RATIO, FREQUENCY_STEP_WEEKS, NEW_DAY_RATIO, NEW_DAY_MAX_KM,
} from "./constants.js";
import {
  parseCurrentKm, parseTargetKm, parseTimeline,
  buildBeginnerSession, restSession, strengthSession, buildRaceDaySession,
} from "./sessions.js";

// Local slot helpers (beginner plans only distinguish "rest" vs "run day")
function isRunDay(slotValue) {
  if (!slotValue) return false;
  const v = Array.isArray(slotValue) ? slotValue[0] : slotValue;
  return v && v !== "rest" && v !== "strength";
}
function isStrengthOnlyDay(slotValue) {
  const v = Array.isArray(slotValue) ? slotValue[0] : slotValue;
  return v === "strength";
}

// ── Weekly encouragement notes ──────────────────────────────────
// Every week gets a message — previously mid-plan weeks got nothing at all,
// and repeated week-types showed the identical string every time. Each
// category rotates through several lines; picking is deterministic
// (wn-seeded, not random) so the same plan always renders the same way.
const DOWN_WEEK_NOTES = [
  "⬇ Easy week — lighter load, let your body absorb the training. Don't skip it.",
  "⬇ Recovery week. This is where the fitness actually sticks — trust it.",
  "⬇ Pulling back on purpose this week. Adaptation happens in the rest, not just the running.",
];
const MID_PLAN_NOTES = [
  "👣 Just showing up counts. You're building something that lasts.",
  "🧠 If this still feels like work, good — that's exactly what training is.",
  "👟 Consistency beats intensity. You're doing this exactly right.",
  "🌤 No fireworks this week, just steady work. That's the job.",
];
const LATE_PLAN_NOTES = [
  "💪 The runs are getting longer. You've already done the hard part — keep going.",
  "🚀 Look how far you've come already — this used to feel impossible.",
  "🏃 Getting real now. Trust the legs you've built.",
];
const GOAL_WEEK_NOTES = [
  (goalKm) => `🎯 Goal week — you're running ${goalKm}km. This is what all those weeks were for.`,
  (goalKm) => `🎯 This is it. ${goalKm}km. Every session got you here.`,
];

function pickNote(wn, isDown, isGoalWeek, pct, goalKm, freqJustIncreased, fellShort, heroKm) {
  if (wn === 1) return "🌱 Week 1 — start where you are. Walk any time you need to. Finishing is the whole goal.";
  if (isGoalWeek) return GOAL_WEEK_NOTES[wn % GOAL_WEEK_NOTES.length](goalKm);
  if (fellShort)
    return `📍 You're at ${heroKm}km, not quite the original ${goalKm}km goal yet — the timeline asked for more than was safe to add. Keep going at this pace and you'll get there without breaking down.`;
  if (freqJustIncreased)
    return "➕ Added a new run day this week — kept it short on purpose. It'll grow on its own from here; don't rush it.";
  if (isDown)     return DOWN_WEEK_NOTES[wn % DOWN_WEEK_NOTES.length];
  if (pct > 0.6)  return LATE_PLAN_NOTES[wn % LATE_PLAN_NOTES.length];
  return MID_PLAN_NOTES[wn % MID_PLAN_NOTES.length];
}

/**
 * Generate a Couch-to-Distance beginner plan.
 *
 * @param {object} profile - {
 *     currentLongest, targetDistance, targetDistanceKm, timeline,
 *     currentDaysPerWeek, maxDaysPerWeek, dayPlan, planStartDate,
 *     refDistance?, refTime?
 *   }
 * @param {object} [feedbackMap] - reserved for future load adjustment
 * @returns {Week[]} array of week objects
 */
export function generateBeginnerPlan(profile, feedbackMap = {}) {
  if (!profile) return [];

  const dayPlan    = profile.dayPlan || {};
  const planAnchor = profile.planStartDate || todaySydney();
  const startKm    = parseCurrentKm(profile.currentLongest);
  const goalKm     = parseTargetKm(profile.targetDistance, profile.targetDistanceKm);

  // Race-anchored mode: if a real event date is given, the plan length comes
  // from the calendar — final week contains the race, race day gets the race
  // session, and the week before is a taper. Otherwise timeline preset.
  const raceDate = profile.raceDate ? new Date(profile.raceDate + "T00:00:00") : null;
  const anchorDate = new Date(
    (typeof planAnchor === "string" ? planAnchor : planAnchor.toISOString().slice(0, 10)) + "T00:00:00"
  );
  let weeks;
  let raceWeekNum = null;
  let raceDayId   = null;
  if (raceDate && !isNaN(raceDate) && raceDate > anchorDate) {
    const diffDays = Math.floor((raceDate - anchorDate) / 86400000);
    weeks = Math.max(2, Math.floor(diffDays / 7) + 1);
    raceWeekNum = weeks;
    raceDayId = DAYS[(raceDate.getDay() + 6) % 7].id; // JS Sunday=0 → our Monday-first index
  } else {
    weeks = parseTimeline(profile.timeline);
  }

  // How many days they're running NOW (default 1 — assume the least, safest
  // starting point if this wasn't asked) vs. the ceiling they could run.
  // `healthyFreq` is kept as a fallback for profiles saved before this field
  // existed.
  const startFreq = Math.max(1, Math.min(5, profile.currentDaysPerWeek || 1));
  const maxFreq   = Math.max(startFreq, Math.min(5, profile.maxDaysPerWeek || profile.healthyFreq || 3));

  const ep = (() => {
    const paces = derivePaces(profile);
    return Math.max(BEGINNER_PACE.min, Math.min(BEGINNER_PACE.max, paces.ep));
  })();

  // Run days in calendar order — but if the user designated a "Long(er)" day
  // in their week planner, it leads the list and becomes the hero day: the
  // one that carries the volume growth week to week. Everything else stays
  // a shorter supporting run.
  const allRunDays = DAYS.filter(d => isRunDay(dayPlan[d.id])).map(d => d.id);
  const slotOf = id => {
    const v = dayPlan[id];
    return Array.isArray(v) ? v[0] : v;
  };
  // parkrun days are a fixed 5km standing commitment — many people's whole
  // goal is Saturday parkrun. They're prescribed every week as-is and sit
  // OUTSIDE the growth logic: the building happens on the other run days.
  const parkrunDays = allRunDays.filter(id => slotOf(id) === "parkrun");
  const growthPool  = allRunDays.filter(id => slotOf(id) !== "parkrun");
  const longDays = growthPool.filter(id => slotOf(id) === "long");
  const runDays = longDays.length > 0
    ? [...longDays, ...growthPool.filter(id => slotOf(id) !== "long")]
    : growthPool;

  // Days are unlocked one at a time as frequency ramps, in calendar order.
  // Each unlocked day tracks its OWN longest session so far — a newly-added
  // day starts short and grows independently; it never inherits the
  // established ("hero") day's distance.
  // If a parkrun day exists, it occupies one of the current-frequency slots
  // (it's the run they already do); growth days fill the rest — and since
  // they're the "additional" runs alongside an established 5km, they start
  // at a comfortable 3-4km instead of the full baseline.
  const growthSlots = Math.max(parkrunDays.length > 0 ? startFreq - parkrunDays.length : startFreq,
                               parkrunDays.length > 0 && runDays.length > 0 ? 1 : 0);
  let unlockedOrder = runDays.slice(0, Math.min(Math.max(growthSlots, 0), runDays.length));
  const growthStartKm = parkrunDays.length > 0
    ? Math.max(1, Math.min(NEW_DAY_MAX_KM, Math.round(startKm * NEW_DAY_RATIO * 10) / 10))
    : startKm;
  const longestByDay = {};
  unlockedOrder.forEach(id => { longestByDay[id] = growthStartKm; });
  let lastAddWeek = 0; // week the last extra day was added (0 = none yet → first add lands week 2)

  const result = [];
  let peakTrained = startKm; // longest single session actually prescribed — for race-day honesty

  for (let i = 0; i < weeks; i++) {
    const wn  = i + 1;
    const pct = wn / weeks;
    const isRaceWeek  = raceWeekNum !== null && wn === raceWeekNum;
    const isTaperWeek = raceWeekNum !== null && wn === raceWeekNum - 1;
    // Modulo recovery week — but never immediately before the taper, or the
    // plan ends on two reduced weeks back-to-back and the build stalls.
    const preTaper   = raceWeekNum !== null && wn === raceWeekNum - 2;
    const isDown     = isTaperWeek || (wn % 3 === 0 && wn < weeks - 1 && !preTaper);
    const isFinalStretch = wn >= weeks - 1; // positional only — used for gating, not messaging

    // Frequency ramp: the first extra day comes in at week 2 (it starts
    // short, so the load bump is small — waiting weeks for it just stalls
    // the plan on short timelines), then hold FREQUENCY_STEP_WEEKS between
    // additions. Never during a down week or the closing stretch, never
    // past maxFreq or past the days the user actually made available.
    let freqJustIncreased = false;
    if (wn > 1 && !isDown && !isFinalStretch &&
        wn - lastAddWeek >= FREQUENCY_STEP_WEEKS - 1 &&
        unlockedOrder.length < maxFreq &&
        unlockedOrder.length < runDays.length) {
      const nextDay = runDays[unlockedOrder.length];
      unlockedOrder = [...unlockedOrder, nextDay];
      longestByDay[nextDay] = 0; // no history yet — sized explicitly below
      freqJustIncreased = true;
      lastAddWeek = wn;
    }

    const heroDay = unlockedOrder[0];

    // ── Race week: everything is in service of race day ──────────
    // Checked BEFORE the no-growth-day fallback below — a real booked race
    // must always win, even for a parkrun-only profile with no Long(er) day.
    // 1–2 short shakeout runs earlier in the week (never the day before),
    // the race itself on its actual calendar day, rest everywhere else.
    if (isRaceWeek) {
      const sessions = {};
      DAYS.forEach(d => { sessions[d.id] = isStrengthOnlyDay(dayPlan[d.id]) ? strengthSession() : restSession(); });

      const raceDayIdx = DAYS.findIndex(d => d.id === raceDayId);
      const shakeoutDays = unlockedOrder
        .map(id => DAYS.findIndex(d => d.id === id))
        .filter(idx => idx >= 0 && idx < raceDayIdx - 1) // strictly before race day, with a clear day off before it
        .slice(0, 2);
      const shakeoutKm = Math.max(1, Math.round(peakTrained * 0.3 * 10) / 10);
      shakeoutDays.forEach(idx => {
        sessions[DAYS[idx].id] = buildBeginnerSession(shakeoutKm, pct, ep, false);
      });

      sessions[raceDayId] = buildRaceDaySession(goalKm, ep, profile.raceName, peakTrained);

      const totalKm = Math.round(
        DAYS.reduce((sum, d) => sum + (sessions[d.id]?.distance || 0), 0) * 10
      ) / 10;

      result.push({
        weekNum: wn,
        phase: "RACE",
        startDate: dateFromAnchor(planAnchor, i),
        isDown: false,
        isPeakLong: true, // race completion is the goal — fires the celebration
        weekLabel: "Race Week",
        sessions,
        totalKm,
        longRunMins: 0,
        note: `🎉 Race week! Short legs-ticking-over runs only, a full rest day before, then ${profile.raceName || "your race"} on ${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][raceDayIdx]}. You've done the work — now enjoy it.`,
        volumeWarning: null,
      });
      continue;
    }

    // No growth day at all — e.g. the user selected ONLY parkrun and no
    // Long(er)/Easy day. parkrun stays fixed at 5km by design (it's a real
    // weekly commitment, not a training variable), so if the goal is
    // further than that, nothing here can carry the ramp toward it. Build
    // the week from just parkrun/strength/rest and say so honestly rather
    // than silently computing a phantom session nobody sees. (Race week is
    // handled above and always wins, even with no growth day.)
    if (!heroDay) {
      const sessions = {};
      DAYS.forEach(d => { sessions[d.id] = isStrengthOnlyDay(dayPlan[d.id]) ? strengthSession() : restSession(); });
      parkrunDays.forEach(dayId => {
        const base = buildBeginnerSession(5, pct, ep, false);
        sessions[dayId] = {
          ...base, wtype: "parkrun", label: "parkrun — 5km 🌳",
          detail: base.detail + "\n\n🌳 It's parkrun — walk breaks are completely normal there, and finishing is the whole point. Tail walker's got your back.",
        };
      });
      const totalKm = Math.round(
        DAYS.reduce((sum, d) => sum + (sessions[d.id]?.distance || 0), 0) * 10
      ) / 10;
      const needsMoreDays = goalKm > 5.25;
      result.push({
        weekNum: wn, phase: "BASE", startDate: dateFromAnchor(planAnchor, i),
        isDown: false, isPeakLong: false, weekLabel: "Build",
        sessions, totalKm, longRunMins: 0,
        note: needsMoreDays
          ? `📍 Only parkrun is selected as a run day, so there's nothing to build toward ${goalKm}km on. Add a Long(er) or Easy day in your week planner if you want to grow past parkrun.`
          : "🌳 Parkrun day. Nothing to build here on purpose — this is the whole plan.",
        volumeWarning: null,
      });
      continue;
    }

    // Hero day carries the plan's overall ramp toward goalKm, capped
    // against its OWN longest session so far (the evidence-based guard).
    const rampProgress = Math.min(1, (wn - 1) / Math.max(1, weeks - 2));
    const desiredHeroKm = startKm + rampProgress * (goalKm - startKm);
    let heroKm = Math.min(desiredHeroKm, longestByDay[heroDay] * SINGLE_SESSION_CAP_RATIO);
    // Down-week floor: relative to the growth day's own starting point —
    // with a parkrun anchoring the week, the growth day starts small, and
    // flooring at the overall baseline would make recovery weeks LONGER
    // than the build weeks around them.
    if (isDown) heroKm = Math.max(growthStartKm * 0.8, heroKm * 0.8);
    heroKm = Math.min(goalKm, Math.round(heroKm * 10) / 10);
    if (!isDown) {
      longestByDay[heroDay] = Math.max(longestByDay[heroDay], heroKm);
      peakTrained = Math.max(peakTrained, heroKm);
    }

    const sessionRatios   = SESSION_RATIOS[unlockedOrder.length] || SESSION_RATIOS[3];
    const secondaryRatios = sessionRatios.slice(0, -1); // hero owns the trailing 1.0

    const sessions = {};
    DAYS.forEach(d => { sessions[d.id] = isStrengthOnlyDay(dayPlan[d.id]) ? strengthSession() : restSession(); });
    sessions[heroDay] = buildBeginnerSession(heroKm, pct, ep, wn === 1);
    if (longDays.length > 0 && sessions[heroDay].wtype !== "rest") {
      // Show it as the Long(er) day — the mountain, not just another easy run.
      sessions[heroDay] = {
        ...sessions[heroDay],
        wtype: "long",
        label: sessions[heroDay].label.replace("Easy Run", "Long(er) Run"),
      };
    }

    // "Goal week" is about actually reaching the goal distance, not just
    // being positionally near the end of the plan. If the single-session
    // safety cap has kept someone well short of goalKm — because the
    // timeline asked for more than could be safely delivered — say so
    // honestly rather than claiming a goal that wasn't reached.
    // In race-anchored mode neither applies to build weeks: the race week
    // itself (handled above) is the goal, whatever the training peak was.
    // A weekly parkrun at/above the goal distance means the goal is already
    // being run every Saturday — that IS the goal met, whatever the other
    // days build to. Threshold has a small tolerance so a 9.4km peak
    // against a 10km goal isn't declared a failure over rounding.
    const parkrunMeetsGoal = parkrunDays.length > 0 && goalKm <= 5.05;
    const isGoalWeek = raceWeekNum === null && isFinalStretch &&
      (parkrunMeetsGoal || heroKm >= goalKm * 0.95 - 0.2);
    const fellShort  = raceWeekNum === null && isFinalStretch && !isGoalWeek;

    unlockedOrder.forEach((dayId, idxFromOldest) => {
      if (dayId === heroDay) return; // already built above

      const isNewThisWeek = freqJustIncreased && dayId === unlockedOrder[unlockedOrder.length - 1];
      if (isNewThisWeek) {
        // Starts comfortably short on purpose — ~70% of the growth day,
        // never over 4km at introduction — then builds its own history
        // from here, independently, next week.
        const sessKm = Math.max(0.5, Math.min(NEW_DAY_MAX_KM, Math.round(heroKm * NEW_DAY_RATIO * 10) / 10));
        longestByDay[dayId] = sessKm;
        sessions[dayId] = buildBeginnerSession(sessKm, pct, ep, false);
        return;
      }

      // Established secondary day: more senior (earlier-unlocked) days sit
      // closer to the hero's distance; each is still capped against its
      // own history, so a day can never spike either.
      const seniorityRank = idxFromOldest - 1; // 0 = most senior secondary
      const ratioIdx = Math.max(0, Math.min(secondaryRatios.length - 1, secondaryRatios.length - 1 - seniorityRank));
      const ratio = secondaryRatios[ratioIdx] ?? 0.7;

      const desired = heroKm * ratio;
      let sessKm = Math.min(desired, (longestByDay[dayId] || Math.min(NEW_DAY_MAX_KM, startKm * NEW_DAY_RATIO)) * SINGLE_SESSION_CAP_RATIO);
      if (isDown) sessKm = sessKm * 0.8;
      sessKm = Math.max(0.5, Math.round(sessKm * 10) / 10);
      if (!isDown) longestByDay[dayId] = Math.max(longestByDay[dayId] || 0, sessKm);
      sessions[dayId] = buildBeginnerSession(sessKm, pct, ep, false);
    });

    // Fixed parkrun session(s) — 5km every week, walk breaks welcome.
    parkrunDays.forEach(dayId => {
      const base = buildBeginnerSession(5, pct, ep, false);
      sessions[dayId] = {
        ...base,
        wtype: "parkrun", // own type — BRONIES stays Wed/Fri-only everywhere else in the app
        label: "parkrun — 5km 🌳",
        detail: base.detail +
          "\n\n🌳 It's parkrun — walk breaks are completely normal there, and finishing is the whole point. Tail walker's got your back.",
      };
    });

    const totalKm = Math.round(
      DAYS.reduce((sum, d) => sum + (sessions[d.id]?.distance || 0), 0) * 10
    ) / 10;

    const note = isTaperWeek
      ? "🪫→🔋 Taper week — deliberately light so your legs are fresh and bouncy on race day. Resting IS the training now."
      : pickNote(wn, isDown, isGoalWeek, pct, goalKm, freqJustIncreased, fellShort, heroKm);

    result.push({
      weekNum: wn,
      phase: "BASE",
      startDate: dateFromAnchor(planAnchor, i),
      isDown,
      isPeakLong: isGoalWeek,
      weekLabel: isTaperWeek ? "Taper Week" : isDown ? "Easy Week" : isGoalWeek ? "Goal Week" : "Build",
      sessions,
      totalKm,
      longRunMins: 0,
      note,
      volumeWarning: null,
    });
  }

  return result;
}
