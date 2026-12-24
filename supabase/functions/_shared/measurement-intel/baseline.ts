// One series, one site day → a verdict (spec §7.3). Daily robust baseline (same weekday, else 28 days) when the
// expectation is ≥ 20/day; otherwise a 7-day Poisson window with overdispersion; rates use a pooled binomial z.
// Every p is compared with the site day's family cut (Bonferroni). Only `measured` days count; a not_measured or
// unknown day is never a zero. After a material change on day c, [c, c+6] keeps the old baseline and from c+7 only
// days ≥ c are reference days.
import type { SeriesPoint } from './series.ts';
import { THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type Method = 'daily' | 'weekly_poisson' | 'rate';
export type AnomalyKind = 'drop' | 'spike' | 'zero_while_active' | 'rate_shift';
export type VerdictStatus = 'ok' | 'anomaly' | 'not_measured' | 'insufficient_history' | 'insufficient_data';
export interface Band { median: number; low: number; high: number }
export interface Verdict {
  status: VerdictStatus;
  method: Method | null;
  kind: AnomalyKind | null;
  observed: number | null;
  expected: Band | null;
  score: number | null;
  p: number | null;
  relChange: number | null;
  windowDays: 1 | 7 | null;
}
export interface EvalOpts { rate?: boolean; testsInFamily?: number; rebaselineFrom?: string | null }

const EMPTY = { method: null, kind: null, observed: null, expected: null, score: null, p: null, relChange: null, windowDays: null };
const bare = (status: VerdictStatus, method: Method | null = null): Verdict => ({ ...EMPTY, status, method });

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mad(xs: number[]): number {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

export function lnGamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  const x = z - 1;
  let a = 0.99999999999980993;
  for (let i = 0; i < 8; i++) a += LANCZOS[i] / (x + i + 1);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

const logPmf = (i: number, lambda: number) => i * Math.log(lambda) - lambda - lnGamma(i + 1);

/** P(X ≤ k) for X ~ Poisson(λ). */
export function poissonLower(k: number, lambda: number): number {
  if (k < 0) return 0;
  if (lambda <= 0) return 1;
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(logPmf(i, lambda));
  return Math.min(1, s);
}

/** P(X ≥ k) for X ~ Poisson(λ), summed from k upward (no 1 − x cancellation in the far tail). */
export function poissonUpper(k: number, lambda: number): number {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  let s = 0;
  for (let i = k; i < k + 100000; i++) {
    const t = Math.exp(logPmf(i, lambda));
    s += t;
    if (i > lambda && t <= s * 1e-12) break;
  }
  return Math.min(1, s);
}

/** Complementary error function (Chebyshev fit, fractional error < 1.2e-7). */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
    + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
    + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Two-sided normal tail of z. */
export const normalTwoSided = (z: number): number => erfc(Math.abs(z) / Math.SQRT2);

/** The p-value a result must reach in a family of m tests: min(pThreshold, familyAlpha / m). */
export const familyCut = (testsInFamily: number): number =>
  Math.min(T.pThreshold, T.familyAlpha / Math.max(1, testsInFamily));

type Skip = (day: string) => boolean;

const isMeasured = (p: SeriesPoint | undefined): p is SeriesPoint & { value: number } =>
  !!p && p.coverage === 'measured' && p.value !== null;

function countKind(observed: number, expected: number): AnomalyKind {
  if (observed === 0) return 'zero_while_active';
  return observed < expected ? 'drop' : 'spike';
}

/** Same weekday over 12 weeks (≥ 6), else the last 28 days (≥ 14); skipped days never count. */
function referenceValues(byDay: Map<string, SeriesPoint>, day: string, skip: Skip): number[] | null {
  const take = (d: string) => { const p = byDay.get(d); return !skip(d) && isMeasured(p) ? p.value : null; };
  const weekday: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) { const v = take(addDays(day, -7 * w)); if (v !== null) weekday.push(v); }
  if (weekday.length >= T.sameWeekdayMin) return weekday;
  const recent: number[] = [];
  for (let i = 1; i <= T.fallbackDays; i++) { const v = take(addDays(day, -i)); if (v !== null) recent.push(v); }
  return recent.length >= T.fallbackMin ? recent : null;
}

function dailyVerdict(obs: number, ref: number[], cut: number): Verdict {
  const med = median(ref);
  const s = Math.max(1.4826 * mad(ref), Math.sqrt(med), 1);
  const z = (obs - med) / s;
  const rel = (obs - med) / med;
  const p = normalTwoSided(z);
  const expected = { median: med, low: Math.max(0, med - T.zThreshold * s), high: med + T.zThreshold * s };
  const hit = Math.abs(z) >= T.zThreshold && p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'daily', kind: hit ? countKind(obs, med) : null, observed: obs,
    expected, score: z, p, relChange: rel, windowDays: 1 };
}

/** Sum of the 7 days ending on `end`, or null when one of them is not measured (or skipped when `skip` is given). */
function windowSum(byDay: Map<string, SeriesPoint>, end: string, skip: Skip | null): number | null {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(end, -i);
    const p = byDay.get(d);
    if (!isMeasured(p) || (skip && skip(d))) return null;
    sum += p.value;
  }
  return sum;
}

function weeklyVerdict(byDay: Map<string, SeriesPoint>, day: string, skip: Skip, cut: number): Verdict {
  const cur = windowSum(byDay, day, null);
  if (cur === null) return bare('insufficient_data', 'weekly_poisson');
  const sums: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) {
    const s = windowSum(byDay, addDays(day, -7 * w), skip);
    if (s !== null) sums.push(s);
  }
  if (sums.length < T.sameWeekdayMin) return bare('insufficient_history', 'weekly_poisson');
  const lambda = median(sums);
  if (lambda < T.minWeeklyExpected) return bare('insufficient_data', 'weekly_poisson');
  const mean = sums.reduce((a, b) => a + b, 0) / sums.length;
  const variance = sums.reduce((a, b) => a + (b - mean) ** 2, 0) / sums.length;
  const phi = Math.max(1, mean > 0 ? variance / mean : 1);
  const k = Math.round(cur / phi);
  const p = cur < lambda ? poissonLower(k, lambda / phi) : poissonUpper(k, lambda / phi);
  const rel = (cur - lambda) / lambda;
  const sd = Math.sqrt(lambda * phi);
  const hit = p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'weekly_poisson', kind: hit ? countKind(cur, lambda) : null,
    observed: cur, expected: { median: lambda, low: Math.max(0, lambda - T.zThreshold * sd), high: lambda + T.zThreshold * sd },
    score: (cur - lambda) / sd, p, relChange: rel, windowDays: 7 };
}

function rateVerdict(byDay: Map<string, SeriesPoint>, day: string, skip: Skip, cut: number): Verdict {
  let x1 = 0, n1 = 0, x0 = 0, n0 = 0, refDays = 0;
  for (let i = 0; i < 7; i++) {
    const p = byDay.get(addDays(day, -i));
    if (isMeasured(p) && p.denominator !== null) { x1 += p.value; n1 += p.denominator; }
  }
  for (let i = 7; i <= 90; i++) {
    const d = addDays(day, -i);
    const p = byDay.get(d);
    if (skip(d) || !isMeasured(p) || p.denominator === null || p.denominator <= 0) continue;
    x0 += p.value; n0 += p.denominator; refDays++;
  }
  if (refDays < T.fallbackMin) return bare('insufficient_history', 'rate');
  if (n1 < T.rateMinDenominator || n0 < T.rateMinDenominator) return bare('insufficient_data', 'rate');
  const p1 = x1 / n1, p0 = x0 / n0, pp = (x0 + x1) / (n0 + n1);
  const se = Math.sqrt(pp * (1 - pp) * (1 / n0 + 1 / n1));
  const z = se > 0 ? (p1 - p0) / se : 0;
  const p = normalTwoSided(z);
  const rel = p0 > 0 ? (p1 - p0) / p0 : (p1 > 0 ? Infinity : 0);
  const half = T.zThreshold * Math.sqrt((p0 * (1 - p0)) / n1);
  const hit = Math.abs(z) >= T.zThreshold && p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'rate', kind: hit ? 'rate_shift' : null, observed: p1,
    expected: { median: p0, low: Math.max(0, p0 - half), high: Math.min(1, p0 + half) }, score: z, p,
    relChange: Number.isFinite(rel) ? rel : null, windowDays: 7 };
}

/**
 * The verdict for `day`. `excluded` = days of known anomalies or fault quality periods, left out of the baseline.
 * `testsInFamily` = m for the Bonferroni cut. `rebaselineFrom` = day c of the last material change for this series.
 */
export function evaluateDay(points: SeriesPoint[], day: string, excluded: Set<string> = new Set(),
  { rate = false, testsInFamily = 1, rebaselineFrom = null }: EvalOpts = {}): Verdict {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const cur = byDay.get(day);
  if (!isMeasured(cur)) return bare('not_measured');
  const cut = familyCut(testsInFamily);
  const since = rebaselineFrom && day >= addDays(rebaselineFrom, T.transitionDays) ? rebaselineFrom : null;
  const skip: Skip = (d) => excluded.has(d) || (since !== null && d < since);
  if (rate) return rateVerdict(byDay, day, skip, cut);
  const ref = referenceValues(byDay, day, skip);
  if (!ref) return bare('insufficient_history');
  if (median(ref) >= T.minDailyExpected) return dailyVerdict(cur.value, ref, cut);
  return weeklyVerdict(byDay, day, skip, cut);
}
