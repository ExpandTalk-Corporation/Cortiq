// One step of the detector for one series (spec §7.3 step 6): open on an anomalous day, extend while it lasts,
// resolve after THRESHOLDS.resolveDays measured ok days since the last anomalous day. not_measured and unknown days
// (both 'not_measured' verdicts) are skipped, never counted; any other non-ok day breaks the run of ok days.
import type { SeriesPoint } from './series.ts';
import type { EvalOpts, Verdict } from './baseline.ts';
import { evaluateDay } from './baseline.ts';
import { THRESHOLDS } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type StepAction = 'none' | 'open' | 'extend' | 'resolve';

export function stepSeries(points: SeriesPoint[], day: string, open: { day_to: string } | null,
  excluded: Set<string>, opts: EvalOpts = {}): { action: StepAction; verdict: Verdict } {
  const verdict = evaluateDay(points, day, excluded, opts);
  if (verdict.status === 'anomaly') return { action: open ? 'extend' : 'open', verdict };
  if (!open) return { action: 'none', verdict };
  let okDays = 0;
  for (let d = day; d > open.day_to; d = addDays(d, -1)) {
    const v = d === day ? verdict : evaluateDay(points, d, excluded, opts);
    if (v.status === 'not_measured') continue;
    if (v.status !== 'ok') break;
    okDays++;
  }
  return { action: okDays >= THRESHOLDS.resolveDays ? 'resolve' : 'none', verdict };
}
