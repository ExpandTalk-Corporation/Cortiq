// Adaptive traffic baseline (spec docs/superpowers/specs/2026-12-07-adaptive-traffic-baseline-design.md).
// Robust statistics only: per site, stream and segment, a protected median baseline with a MAD band, and
// shape/explanation rules that label the excess. Every constant below is part of METHOD_VERSION; change
// one and bump the version. No imports: the foundation tests import this file directly.

export const METHOD_VERSION = 'atb-1';

export const SEGMENTS = ['direct', 'referral', 'search', 'campaign', 'email'] as const;
export type Segment = typeof SEGMENTS[number];

// The SQL twin traffic_segment() in 20261231200024_traffic_baseline.sql is built from the same lists
// (tests/foundation/traffic-baseline.test.mjs keeps them equal).
export const SEARCH_ENGINES = ['google', 'bing', 'duckduckgo', 'yahoo', 'ecosia', 'yandex', 'baidu', 'startpage', 'qwant', 'brave', 'kagi'];
export const EMAIL_MEDIUMS = ['email', 'e-mail', 'newsletter'];
const SEARCH_RE = new RegExp(`(^|\\.)(${SEARCH_ENGINES.join('|')})\\.`, 'i');

export function trafficSegment(referrerDomain: string | null, utmSource: string | null, utmMedium: string | null): Segment {
  if (EMAIL_MEDIUMS.includes((utmMedium ?? '').toLowerCase())) return 'email';
  if (utmSource) return 'campaign';
  if (!referrerDomain) return 'direct';
  return SEARCH_RE.test(referrerDomain) ? 'search' : 'referral';
}

export const C = {
  window: 28,
  k: 2.5,
  madScale: 1.4826,
  minSpread: 2,
  weekdayClamp: [0.7, 1.3] as const,
  weekdayMinDays: 3,
  growthPerWeek: 0.25,
  growthMinStep: 5,
  learningDays: 7,
  fullDays: 14,
  wideFactor: 1.5,
  persistDays: 14,
  minShapeRules: 2,
  learningMinVisits: 20,
  measuredShare: 0.5,
  singlePage: { over: 0.25, min: 0.85, fixed: 0.9 },
  entry: { over: 0.30, fixed: 0.8 },
  hours: { share: 0.5, top: 3, baselineSpread: 10 },
  zero: { over: 0.30, fixed: 0.8 },
  device: { over: 0.30, fixed: 0.9 },
  directExcessShare: 0.8,
  referralDomains: 3,
  referralDomainShare: 0.1,
  engagedTolerance: 0.15,
  serverLog: { factor: 2, min: 20 },
};

/** Daily shape of one segment (aggregate_shape_daily). null fields are missing, never zero. */
export interface Shape {
  visits: number;
  single: number;
  topEntryShare: number | null;
  hours: number[] | null;
  engaged: number;
  measured: number;
  zero: number;
  devices: Record<string, number>;
}
export interface SegmentDay { visits: number; shape?: Shape | null; referrers?: Record<string, number> }
export interface DaySupport { gscSearchRise?: boolean; serverLogBotRise?: boolean; otherStreamCalm?: boolean }
export interface DayInput { day: string; segments: Partial<Record<Segment, SegmentDay>>; support?: DaySupport }

export type Label = 'normal' | 'explained_peak' | 'suspected_automated' | 'unexplained_anomaly';
export interface BaselineRow {
  day: string;
  segment: Segment;
  methodVersion: string;
  observed: number;
  expected: number | null;
  bandLow: number | null;
  bandHigh: number | null;
  excessLow: number | null;
  excessHigh: number | null;
  /** null while learning without a label: no estimate, not "normal". */
  label: Label | null;
  rules: string[];
  support: string[];
  /** Signals a rule needed but the day did not have (missing data, not zero). */
  missing: string[];
  status: 'ok' | 'learning';
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const share = (a: number, b: number) => (b > 0 ? a / b : 0);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round = (x: number) => Math.round(x * 100) / 100;
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const measuredOk = (s: Shape) => s.visits > 0 && share(s.measured, s.visits) >= C.measuredShare;
const topDevice = (s: Shape) => Object.entries(s.devices).sort((a, b) => b[1] - a[1])[0] as [string, number] | undefined;

interface Band { n: number; expected: number; low: number; high: number; level: number }

/** Labels the excess for one segment and day (§3.3, §3.4). */
function rulesFor(seg: Segment, cur: SegmentDay, base: SegmentDay[], ctx: { directShare: number; support: DaySupport; excess: number; baseReferrers: Record<string, number> }) {
  const shape: string[] = [];
  const expl: string[] = [];
  const missing: string[] = [];
  const s = cur.shape;
  const baseShapes = base.map((b) => b.shape).filter((x): x is Shape => !!x && x.visits > 0);
  const hasBase = baseShapes.length > 0;

  if (s && s.visits > 0) {
    const single = share(s.single, s.visits);
    const bSingle = hasBase ? median(baseShapes.map((b) => share(b.single, b.visits))) : null;
    if (bSingle === null ? single >= C.singlePage.fixed : single >= bSingle + C.singlePage.over && single >= C.singlePage.min) shape.push('single_page_flood');

    if (s.topEntryShare === null) missing.push('entry_concentration');
    else {
      const bEntry = baseShapes.filter((b) => b.topEntryShare !== null).map((b) => b.topEntryShare as number);
      if (bEntry.length ? s.topEntryShare >= median(bEntry) + C.entry.over : s.topEntryShare >= C.entry.fixed) shape.push('entry_concentration');
    }

    if (!s.hours) missing.push('hour_concentration');
    else {
      const top = [...s.hours].sort((a, b) => b - a).slice(0, C.hours.top).reduce((a, b) => a + b, 0);
      const spread = Array.from({ length: 24 }, (_, h) => baseShapes.reduce((a, b) => a + (b.hours?.[h] ?? 0), 0)).filter((x) => x > 0).length;
      if (share(top, s.visits) >= C.hours.share && spread >= C.hours.baselineSpread) shape.push('hour_concentration');
    }

    if (!measuredOk(s)) missing.push('zero_duration');
    else {
      const bZero = baseShapes.filter(measuredOk).map((b) => share(b.zero, b.visits));
      const z = share(s.zero, s.visits);
      if (bZero.length ? z >= median(bZero) + C.zero.over : z >= C.zero.fixed) shape.push('zero_duration');
    }

    const dev = topDevice(s);
    if (dev) {
      const d = share(dev[1], s.visits);
      const bDev = baseShapes.map((b) => share(b.devices[dev[0]] ?? 0, b.visits));
      if (bDev.length ? d >= median(bDev) + C.device.over : d >= C.device.fixed) shape.push('device_skew');
    }
  } else {
    missing.push('shape');
  }
  if (seg === 'direct' && ctx.directShare >= C.directExcessShare) shape.push('no_explanation_segment');

  if (seg === 'campaign' || seg === 'email') expl.push('campaign');
  if (seg === 'referral' && cur.referrers) {
    const rises = Object.entries(cur.referrers).map(([d, v]) => v - (ctx.baseReferrers[d] ?? 0));
    if (rises.filter((r) => r >= C.referralDomainShare * ctx.excess).length >= C.referralDomains) expl.push('referral_spread');
  }
  if (seg === 'search' && ctx.support.gscSearchRise) expl.push('search_growth');
  if (s && measuredOk(s)) {
    const bEng = baseShapes.filter(measuredOk).map((b) => share(b.engaged, b.visits));
    if (bEng.length && Math.abs(share(s.engaged, s.visits) - median(bEng)) <= C.engagedTolerance) expl.push('engagement_like_normal');
  } else missing.push('engagement_like_normal');

  // An explanation wins only without shape evidence; conflicting evidence is reported as unexplained.
  const label: Label = expl.length && !shape.length ? 'explained_peak'
    : shape.length >= C.minShapeRules && !expl.length ? 'suspected_automated'
    : 'unexplained_anomaly';
  return { label, rules: [...shape, ...expl], missing };
}

/** Runs the baseline over one stream of a site. `days` must be contiguous, oldest first, from the
 *  stream's first day with data; a segment absent on a day is an observed 0 for that day. */
export function runBaseline(days: DayInput[]): BaselineRow[] {
  const out: BaselineRow[] = [];
  const labels: Record<Segment, (Label | null)[]> = Object.fromEntries(SEGMENTS.map((s) => [s, []])) as never;
  const levels: Record<Segment, (number | null)[]> = Object.fromEntries(SEGMENTS.map((s) => [s, []])) as never;
  const seg = (d: DayInput, s: Segment): SegmentDay => d.segments[s] ?? { visits: 0 };

  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    const support = day.support ?? {};
    const bands = {} as Record<Segment, Band>;
    const usableIdx = {} as Record<Segment, number[]>;

    for (const s of SEGMENTS) {
      const from = Math.max(0, i - C.window);
      // A run of unexplained days ending yesterday that has lasted persistDays is a level shift: re-admit it.
      let run = 0;
      for (let j = i - 1; j >= from && labels[s][j] === 'unexplained_anomaly'; j--) run++;
      const idx: number[] = [];
      for (let j = from; j < i; j++) {
        const l = labels[s][j];
        // null = a learning day nothing flagged; every other label stays out unless it is the level shift.
        if (l === 'normal' || l === null || (run >= C.persistDays && j >= i - run)) idx.push(j);
      }
      usableIdx[s] = idx;
      const ys = idx.map((j) => seg(days[j], s).visits);
      const n = ys.length;
      let level = median(ys);
      const lvl7 = i >= 7 ? levels[s][i - 7] : null;
      const corroborated = s === 'search' && !!support.gscSearchRise;
      if (n >= C.fullDays && lvl7 !== null && !corroborated) {
        level = Math.min(level, Math.max(lvl7 * (1 + C.growthPerWeek), lvl7 + C.growthMinStep));
      }
      const mad = median(ys.map((y) => Math.abs(y - median(ys))));
      let spread = Math.max(C.madScale * mad, Math.sqrt(level), C.minSpread);
      if (n < C.fullDays) spread *= C.wideFactor;
      let w = 1;
      if (n >= C.fullDays && level > 0) {
        const same = idx.filter((j) => weekday(days[j].day) === weekday(day.day)).map((j) => seg(days[j], s).visits / level);
        if (same.length >= C.weekdayMinDays) w = clamp(median(same), C.weekdayClamp[0], C.weekdayClamp[1]);
      }
      const expected = level * w;
      bands[s] = { n, level, expected, low: Math.max(0, expected - C.k * spread), high: expected + C.k * spread };
    }

    const excessMid = (s: Segment) => (bands[s].n >= C.learningDays ? Math.max(0, seg(day, s).visits - bands[s].high) : 0);
    const totalExcess = SEGMENTS.reduce((a, s) => a + excessMid(s), 0);

    for (const s of SEGMENTS) {
      const cur = seg(day, s);
      const b = bands[s];
      const base = usableIdx[s].map((j) => seg(days[j], s));
      const baseReferrers: Record<string, number> = {};
      const refDays = base.filter((x) => x.referrers);
      for (const d of new Set(refDays.flatMap((x) => Object.keys(x.referrers!)))) {
        baseReferrers[d] = median(refDays.map((x) => x.referrers![d] ?? 0));
      }
      const learning = b.n < C.learningDays;
      let label: Label | null = null;
      let rules: string[] = [];
      let missing: string[] = [];
      let excessLow: number | null = 0;
      let excessHigh: number | null = 0;

      if (learning) {
        // No band yet: fixed-threshold shape rules only, and the excess is not measurable.
        excessLow = excessHigh = null;
        if (cur.visits >= C.learningMinVisits) {
          const r = rulesFor(s, cur, [], { directShare: 0, support, excess: cur.visits, baseReferrers: {} });
          const shapeRules = r.rules.filter((x) => !['campaign', 'referral_spread', 'search_growth', 'engagement_like_normal'].includes(x));
          if (shapeRules.length >= C.minShapeRules) { label = 'suspected_automated'; rules = shapeRules; missing = r.missing; }
        }
      } else if (cur.visits > b.high) {
        excessLow = cur.visits - b.high;
        excessHigh = cur.visits - b.low;
        const r = rulesFor(s, cur, base, { directShare: share(excessMid(s), totalExcess), support, excess: excessLow, baseReferrers });
        ({ label, rules, missing } = r);
      } else {
        label = 'normal';
      }

      const sup: string[] = [];
      if (label === 'suspected_automated' || label === 'unexplained_anomaly') {
        if (support.serverLogBotRise) sup.push('server_log_bot_rise');
        if (support.otherStreamCalm) sup.push('stream_divergence');
      }
      if (rules.includes('search_growth')) sup.push('gsc');

      labels[s][i] = label;
      levels[s][i] = learning ? null : b.level;
      out.push({
        day: day.day, segment: s, methodVersion: METHOD_VERSION, observed: cur.visits,
        expected: learning ? null : round(b.expected),
        bandLow: learning ? null : round(b.low),
        bandHigh: learning ? null : round(b.high),
        excessLow: excessLow === null ? null : round(Math.max(0, excessLow)),
        excessHigh: excessHigh === null ? null : round(Math.max(0, excessHigh)),
        label, rules, support: sup, missing, status: learning ? 'learning' : 'ok',
      });
    }
  }
  return out;
}

/** Period totals: per-day ranges add up (conservative, no independence assumption). */
export function periodTotals(rows: BaselineRow[]) {
  const t = { observed: 0, excessLow: 0, excessHigh: 0, notMeasurable: 0 };
  for (const r of rows) {
    t.observed += r.observed;
    if (r.excessLow === null || r.excessHigh === null) { t.notMeasurable += r.observed; continue; }
    t.excessLow += r.excessLow;
    t.excessHigh += r.excessHigh;
  }
  return { ...t, normalLow: t.observed - t.notMeasurable - t.excessHigh, normalHigh: t.observed - t.notMeasurable - t.excessLow };
}
