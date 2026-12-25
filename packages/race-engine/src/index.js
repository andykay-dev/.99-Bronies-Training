// ─────────────────────────────────────────────────────────────
//  RACE ENGINE — index.js
//  Public exports for @bronies/race-engine.
// ─────────────────────────────────────────────────────────────

export { generateRacePlan }  from "./calculator.js";
export { computeLegFuelling } from "./fuelling.js";
export { recommendGear }      from "./gear.js";
export { recommendAidStationFuel } from "./aidStationFuel.js";
export { parseAidStations, parseBulkCheckpoints } from "./parseAidStations.js";
export { parseCourseNarrative } from "./parseCourseNarrative.js";
export { planRun }            from "./planRun.js";

export {
  CARB_TARGET_PER_HOUR,
  FLUID_TARGET_PER_HOUR,
  NAISMITH_MINS_PER_100M,
  FLASK_ML,
  FUEL_LOOKUP,
  DEFAULT_STRATEGY,
  DEFAULT_LEG,
  CAFFEINE_USEFUL_FROM_KM,
  CAFFEINE_USEFUL_FROM_MINS,
  AID_STATION_ITEMS,
} from "./constants.js";
