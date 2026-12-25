// ─────────────────────────────────────────────────────────────
//  RACE ENGINE — calculator.js
//  generateRacePlan(race, strategy) → RacePlan
//
//  Top-level orchestrator. Derives totals from legs, maps each
//  leg through fuelling, computes daysToGo from engine-core's
//  Sydney-time clock, and appends gear recommendations.
// ─────────────────────────────────────────────────────────────

import { todaySydney, parseLocalDate } from "@bronies/engine-core";
import { computeLegFuelling, finalizeLegFuelling } from "./fuelling.js";
import { recommendGear } from "./gear.js";
import { recommendAidStationFuel } from "./aidStationFuel.js";
import { CARB_TARGET_PER_HOUR } from "./constants.js";

/**
 * @typedef {object} RacePlan
 * @property {number}   globalPaceMinKm  - Overall pace in min/km (target time ÷ distance)
 * @property {number}   totalItems       - Sum of vestItems across all legs
 * @property {number}   peakFlasks       - Maximum flasks required on any single leg
 * @property {number}   daysToGo         - Calendar days from today (Sydney) to race date
 * @property {number}   totalDistKm      - Sum of km across legs
 * @property {number}   totalAscentM     - Sum of gainM across legs
 * @property {import('./fuelling.js').LegFuel[]} legs
 * @property {{ item: string, status: string }[]} gear
 */

/**
 * Generate a complete race day plan.
 *
 * The race object's `distance` field is auto-derived from the sum of leg
 * distances — do not rely on a top-level race.distance field being present
 * (the UI only stores legs). Same for ascent.
 *
 * Returns null if race has no legs or strategy is missing.
 *
 * @param {{ title?: string, date?: string, legs: Array }} race
 * @param {{ targetHours: number, conditions: string, fuelInventory: Array }} strategy
 * @returns {RacePlan|null}
 */
export function generateRacePlan(race, strategy) {
  if (!race || !race.legs || race.legs.length === 0) return null;
  if (!strategy || !strategy.targetHours) return null;

  // Derive totals from legs
  const validLegs = race.legs.filter(l => l.km > 0);
  if (validLegs.length === 0) return null;

  const totalDistKm  = validLegs.reduce((acc, l) => acc + l.km, 0);
  const totalAscentM = validLegs.reduce((acc, l) => acc + (l.gainM || 0), 0);

  // Global pace — based purely on target time and total distance (no Naismith at this level)
  const globalPaceMinKm = (strategy.targetHours * 60) / totalDistKm;

  // Per-leg fuelling base data (time, carbs, fluid, ideal fractional item share)
  const legBases = validLegs.map(leg => computeLegFuelling(leg, totalDistKm, strategy));

  // Apportion the race-wide item total across legs (largest-remainder /
  // Hamilton method) so the sum always equals the honest race-wide total —
  // e.g. a 6.5hr goal on a 30min interval totals exactly 13 items, not
  // "13-ish plus 1 minimum per leg".
  //
  // When one interval applies to the whole race, the total is anchored to
  // the STATED goal time (targetHours), not the sum of per-leg times —
  // climb delays legitimately make individual legs take longer than their
  // flat proportional share of that goal time, but that's a pacing detail,
  // not grounds to silently inflate "how many items for a 6:30 race on a
  // 30min interval" beyond the honest 13. Distribution across legs still
  // uses each leg's relative (climb-adjusted) share, just rescaled so the
  // total matches the goal time exactly. In Auto mode there's no single
  // interval to anchor to, so the natural per-leg sum is used as-is.
  const rawShares = legBases.map(b => b.rawItemShare);
  const rawShareSum = rawShares.reduce((a, b) => a + b, 0);
  const singleInterval = strategy.fuelIntervalMins;
  const totalItemsTarget = singleInterval && rawShareSum > 0
    ? Math.round((strategy.targetHours * 60) / singleInterval)
    : Math.round(rawShareSum);
  const scale = rawShareSum > 0 ? totalItemsTarget / rawShareSum : 0;
  const scaledShares = rawShares.map(v => v * scale);
  const floors = scaledShares.map(Math.floor);
  let remaining = totalItemsTarget - floors.reduce((a, b) => a + b, 0);
  const remainders = scaledShares.map((v, i) => ({ i, frac: v - floors[i] }))
    .sort((a, b) => b.frac - a.frac);
  const finalCounts = [...floors];
  for (let k = 0; k < remainders.length && remaining > 0; k++) {
    finalCounts[remainders[k].i] += 1;
    remaining--;
  }

  const legs = legBases.map((base, i) => finalizeLegFuelling(base, finalCounts[i]));

  // Aid station suggestions — needs cumulative distance AND cumulative time
  // at the START of each leg (caffeine timing is time-based, substitutions
  // are distance/effort-based).
  let cumulativeKm = 0;
  let cumulativeMins = 0;
  for (const leg of legs) {
    leg.aidStation = recommendAidStationFuel(leg, cumulativeKm, cumulativeMins, strategy);
    cumulativeKm += leg.km;
    cumulativeMins += leg.legMins;
  }

  // Summary stats across legs
  const totalItems = legs.reduce((acc, l) => acc + l.vestItems, 0);
  const peakFlasks = legs.reduce((acc, l) => Math.max(acc, l.flasks), 0);

  // Whole-race fuelling summary — what you'll actually be consuming across
  // the full distance, based on your real picks and chosen timing, versus
  // what's recommended. Mirrors the ad-hoc planner's framing at race scale.
  const totalLegMins     = legs.reduce((acc, l) => acc + l.legMins, 0);
  const totalActualCarbsG = legs.reduce((acc, l) => acc + l.actualCarbsG, 0);
  const overallCarbRate  = totalLegMins > 0 ? Math.round(totalActualCarbsG / (totalLegMins / 60)) : 0;
  const targetCarbRate   = Math.round(CARB_TARGET_PER_HOUR);
  const overallGap       = overallCarbRate - targetCarbRate;
  const overallFuelMessage = Math.abs(overallGap) <= 8
    ? `On target across the race — ~${overallCarbRate}g/hr (recommended ~${targetCarbRate}g/hr).`
    : overallGap < 0
    ? `Under-fuelling overall — ~${overallCarbRate}g/hr against a recommended ~${targetCarbRate}g/hr. Tighten up an interval or two, or add items on the longer legs.`
    : `Above the recommended rate overall — ~${overallCarbRate}g/hr vs ~${targetCarbRate}g/hr. Only push this high if you've trained your gut for it.`;

  // Days to race (Sydney calendar, so midnight doesn't flip early for eastern AU users)
  let daysToGo = null;
  if (race.date) {
    const todayStr  = todaySydney(); // "YYYY-MM-DD"
    const todayDate = parseLocalDate(todayStr);
    const raceDate  = parseLocalDate(race.date);
    if (todayDate && raceDate) {
      const msPerDay = 1000 * 60 * 60 * 24;
      daysToGo = Math.round((raceDate - todayDate) / msPerDay);
    }
  }

  // Gear
  const gear = recommendGear(strategy.conditions, race);

  return {
    globalPaceMinKm: Math.round(globalPaceMinKm * 100) / 100,
    totalItems,
    peakFlasks,
    daysToGo,
    totalDistKm:  Math.round(totalDistKm * 10) / 10,
    totalAscentM,
    legs,
    gear,
    overallCarbRate,
    targetCarbRate,
    overallFuelMessage,
  };
}
