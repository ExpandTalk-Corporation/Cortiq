// Measurement Intelligence detector, diagnosis and run numbers (spec §7.3, §7.4, §8). Changing a detector number
// changes what opens an anomaly: bump DETECTOR_VERSION with it (DIAGNOSIS_RULES_VERSION for diagnosis rules,
// MI_RUN_CONTRACT when the shape of what a run writes changes). Imports only a type.
import type { Collector } from './evidence.ts';

export const DETECTOR_VERSION = 'mi-detector-2';
export const DIAGNOSIS_RULES_VERSION = 'mi-diagnosis-2';
export const MI_RUN_CONTRACT = 1;

export const THRESHOLDS = {
  minDailyExpected: 20,        // below this expected value per day the 7-day Poisson window is used
  minWeeklyExpected: 10,       // a 7-day expectation below this is too sparse to judge
  zThreshold: 4,               // floor for the daily and rate methods
  pThreshold: 0.001,           // floor for every method
  familyAlpha: 0.01,           // Bonferroni: p ≤ familyAlpha / m over the m tests of one site day
  minRelativeChange: 0.4,      // and at least 40 % away from the expectation
  resolveDays: 2,              // measured ok days after the last anomalous day
  rateMinDenominator: 10,      // = CONVERSION_ALERT_THRESHOLDS.spikeMinStarts (test)
  sameWeekdayWeeks: 12,
  sameWeekdayMin: 6,
  fallbackDays: 28,
  fallbackMin: 14,
  transitionDays: 7,           // [c, c+6] scored on the old baseline after a material change on day c
  catchUpDays: 3,              // a site that missed runs evaluates at most this many days
  historyDays: 91,             // series window read before the evaluated day
  staleRunMinutes: 15,         // a running run older than this is claimable again
  maxAttempts: 3,              // then it is failed
  siblingSteadyChange: 0.25,   // a sibling within ±25 % of its expectation is steady
  siblingMovedChange: 0.4,     // a sibling at least 40 % away moved
  maxSubjects: 10,             // forms and goals evaluated per site
  topFormsDays: 28,            // forms ranked by starts over this many days
  botSignalFactor: 2,
  botSignalMin: 20,            // filtered hits per day
} as const;

/** Hours after the local day ends before a collector's day is settled (§7.3 step 8). */
export const SETTLE_HOURS: Record<Collector, number> = {
  tracker: 3,
  aggregate_beacon: 3,
  banner: 3,
  server_adapter: 3,
  import: 72,
};
