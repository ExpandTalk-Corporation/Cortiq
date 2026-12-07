// Turns the rows from traffic_baseline_inputs / traffic_baseline_support (20261224000001) into the contiguous
// DayInput[] that runBaseline expects. Pure, so the Node tests cover it without a database.
import { C, SEGMENTS, type BaselineRow, type DayInput, type Segment, type Shape } from './model.ts';

export interface InputRow {
  day: string;
  segment: Segment;
  visits: number;
  referrers?: Record<string, number> | null;
  shape?: Shape | null;
}
export interface SupportRow { day: string; gsc_rise: boolean | null; server_log_hits: number | null }

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Days whose server-log bot hits are ≥ max(min, factor × median of the previous window days). Sites that never
 *  sent server logs (null hits) have no rise, which is missing support, not a calm signal. */
export function serverLogRiseDays(support: SupportRow[]): Set<string> {
  const rows = [...support].sort((a, b) => a.day.localeCompare(b.day));
  const out = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const hits = rows[i].server_log_hits;
    if (hits === null) continue;
    const prev = rows.slice(Math.max(0, i - C.window), i).map((r) => r.server_log_hits).filter((h): h is number => h !== null);
    if (prev.length < C.learningDays) continue;
    if (hits >= Math.max(C.serverLog.min, C.serverLog.factor * median(prev))) out.add(rows[i].day);
  }
  return out;
}

/** Days on which every segment of the other stream was labelled normal (support for "not automated"). */
export function calmDays(rows: BaselineRow[]): Set<string> {
  const byDay = new Map<string, boolean>();
  for (const r of rows) byDay.set(r.day, (byDay.get(r.day) ?? true) && r.status === 'ok' && r.label === 'normal');
  return new Set([...byDay].filter(([, calm]) => calm).map(([day]) => day));
}

/** Contiguous days from the first one with data to `to`; a day without rows is an observed 0 in every segment. */
export function buildDays(rows: InputRow[], to: string, support: SupportRow[], otherCalm?: Set<string>): DayInput[] {
  const withData = rows.filter((r) => r.visits > 0).map((r) => r.day).sort();
  if (!withData.length) return [];
  const byDay = new Map<string, InputRow[]>();
  for (const r of rows) {
    if (!SEGMENTS.includes(r.segment)) continue;
    byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  }
  const gsc = new Map(support.map((s) => [s.day, s.gsc_rise]));
  const logRise = serverLogRiseDays(support);

  const days: DayInput[] = [];
  for (let day = withData[0]; day <= to; day = addDays(day, 1)) {
    const segments: DayInput['segments'] = {};
    for (const r of byDay.get(day) ?? []) {
      segments[r.segment] = { visits: r.visits, shape: r.shape ?? null, ...(r.referrers ? { referrers: r.referrers } : {}) };
    }
    days.push({
      day,
      segments,
      support: {
        gscSearchRise: gsc.get(day) === true,
        serverLogBotRise: logRise.has(day),
        otherStreamCalm: otherCalm?.has(day) ?? false,
      },
    });
  }
  return days;
}

/** traffic_baseline_daily row for one model row. */
export function toDbRow(siteId: string, stream: 'aggregate' | 'sessions', r: BaselineRow, computedAt: string) {
  return {
    site_id: siteId,
    day: r.day,
    stream,
    segment: r.segment,
    method_version: r.methodVersion,
    observed: r.observed,
    expected: r.expected,
    band_low: r.bandLow,
    band_high: r.bandHigh,
    excess_low: r.excessLow,
    excess_high: r.excessHigh,
    label: r.label,
    rules: r.rules,
    support: r.support,
    missing: r.missing,
    status: r.status,
    computed_at: computedAt,
  };
}
