// Deterministic diagnosis (spec §8): evidence → five ranked cause hypotheses, with the §8 hard guards. Pure, no I/O.
// Every number here is a rule; changing one means bumping DIAGNOSIS_RULES_VERSION in thresholds.ts. Support is never
// a quality status: confirmed_fault needs direct evidence (incidents.ts, §10).
import type { DiagnosticEvidence } from './evidence.ts';
import { DIAGNOSIS_RULES_VERSION } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export const CAUSES = ['measurement_fault', 'configuration_change', 'real_change', 'bot_traffic', 'external_event'] as const;
export type Cause = typeof CAUSES[number];
export const SUPPORT = ['none', 'weak', 'moderate', 'strong'] as const;
export type Support = typeof SUPPORT[number];
export type Headline = Cause | 'mixed' | 'unknown';
export interface Hypothesis { cause: Cause; support: Support; for: string[]; against: string[] }
export interface Diagnosis { headline: Headline; hypotheses: Hypothesis[]; rulesVersion: string }

/** How strongly an existing alert points at a measurement fault (0–3). source = alert table, subject.value = kind. */
export function alertWeight(e: DiagnosticEvidence): number {
  if (e.kind !== 'existing_alert') return 0;
  const kind = e.subject.value;
  if (e.source === 'uptime_alerts') return 3;
  if (e.source === 'pipeline_alerts') return kind === 'aggregate_never' ? 0 : 2;
  if (e.source === 'conversion_alerts') return kind === 'form_abandon_spike' ? 1 : 2;
  return 0;
}

const CHANGE_KINDS = new Set(['setting_change', 'snippet_version_change', 'import_run']);

/** 3 = the change is in [from−1, to] (a time zone change anywhere in [from−7, to]); 2 = in [from−7, from−2]. */
export function changeWeight(e: DiagnosticEvidence, from: string, to: string): number {
  const c = e.period.from;
  if (c > to || c < addDays(from, -7)) return 0;
  if (e.subject.value === 'timezone') return 3;
  return c >= addDays(from, -1) ? 3 : 2;
}

export function diagnose(evidence: DiagnosticEvidence[]): Diagnosis {
  const anomalies = evidence.filter((e) => e.kind === 'series_anomaly');
  const lead = anomalies.find((e) => typeof e.observed === 'number' && e.expected);
  const down = !!lead && (lead.observed as number) < lead.expected!.median;
  let from = '9999-12-31', to = '0000-01-01';
  for (const a of anomalies) {
    if (a.period.from < from) from = a.period.from;
    if (a.period.to > to) to = a.period.to;
  }

  const pro = new Map<Cause, string[]>(CAUSES.map((c) => [c, []]));
  const con = new Map<Cause, string[]>(CAUSES.map((c) => [c, []]));
  const support = (c: Cause, e: DiagnosticEvidence) => { pro.get(c)!.push(e.id); };
  const oppose = (c: Cause, e: DiagnosticEvidence) => { con.get(c)!.push(e.id); };
  let sib = 0, alert = 0, conc = 0, ext = 0, cfg = 0;
  let moved = false, spread = false, botConc = false, botSig = false, extMoved = false, extSteady = false;

  for (const e of evidence) {
    const dir = typeof e.observed === 'number' && e.expected ? Math.sign(e.observed - e.expected.median) : 0;
    const same = dir !== 0 && (dir < 0) === down;
    switch (e.kind) {
      case 'sibling_signal_steady':
        oppose('real_change', e);
        if (down) { sib = Math.max(sib, e.confidence === 'confirmed' ? 2 : 1); support('measurement_fault', e); }
        break;
      case 'sibling_signal_moved':
        if (same) { moved = true; support('real_change', e); oppose('measurement_fault', e); }
        break;
      case 'existing_alert': {
        const w = alertWeight(e);
        if (down && w > 0) { alert = Math.max(alert, w); support('measurement_fault', e); }
        break;
      }
      case 'breakdown_concentration':
        if (down) { conc = 1; support('measurement_fault', e); } else { botConc = true; support('bot_traffic', e); }
        break;
      case 'breakdown_spread':
        spread = true; support('real_change', e);
        break;
      case 'bot_signal':
        if (!down) { botSig = true; support('bot_traffic', e); }
        break;
      case 'external_source_moved':
        if (same) { extMoved = true; support('external_event', e); oppose('measurement_fault', e); }
        else if (dir !== 0) oppose('external_event', e);
        break;
      case 'external_source_steady':
        extSteady = true; oppose('external_event', e);
        if (down) { ext = 1; support('measurement_fault', e); }
        break;
      default:
        if (CHANGE_KINDS.has(e.kind)) {
          const w = changeWeight(e, from, to);
          if (w > 0) { cfg = Math.max(cfg, w); support('configuration_change', e); }
        }
    }
  }

  const score: Record<Cause, number> = {
    measurement_fault: Math.min(3, sib + alert + conc + ext),
    configuration_change: cfg,
    real_change: moved ? (spread ? 3 : 2) : (spread ? 1 : 0),
    bot_traffic: botConc && botSig ? 3 : (botConc || botSig ? 2 : 0),
    external_event: extMoved && !extSteady && cfg === 0 && sib === 0 ? 2 : 0,
  };

  const byId = new Map(evidence.map((e) => [e.id, e]));
  const hypotheses: Hypothesis[] = CAUSES.map((cause) => {
    let s = score[cause];
    const ids = pro.get(cause)!;
    const sups = ids.map((id) => byId.get(id)!);
    if (con.get(cause)!.length > 0) s = Math.max(0, s - 1);
    if (sups.length > 0 && sups.every((e) => e.kind === 'snippet_version_change')) s = Math.min(s, 1);
    if (sups.length === 1 && sups[0].kind === 'breakdown_concentration') s = Math.min(s, 1);
    if (sups.length > 0 && sups.every((e) => e.level === 'inferred')) s = Math.min(s, 2);
    return { cause, support: SUPPORT[s], for: ids, against: con.get(cause)! };
  });
  const rank = (h: Hypothesis) => SUPPORT.indexOf(h.support);
  hypotheses.sort((a, b) => rank(b) - rank(a));   // stable: ties keep CAUSES order

  const strong = hypotheses.filter((h) => h.support === 'strong').length;
  const headline: Headline = strong >= 2 ? 'mixed' : (rank(hypotheses[0]) >= 2 ? hypotheses[0].cause : 'unknown');
  return { headline, hypotheses, rulesVersion: DIAGNOSIS_RULES_VERSION };
}

/** The support stored next to headline_cause: the headline's own; mixed = strong; unknown = the top hypothesis'. */
export function headlineSupport(d: Diagnosis): Support {
  if (d.headline === 'mixed') return 'strong';
  if (d.headline === 'unknown') return d.hypotheses[0]?.support ?? 'none';
  return d.hypotheses.find((h) => h.cause === d.headline)?.support ?? 'none';
}

const IMMEDIATE_ALERTS: Record<string, (kind: string | undefined) => boolean> = {
  uptime_alerts: (k) => k === 'down' || k === 'snippet_missing',
  pipeline_alerts: (k) => k !== 'aggregate_never',
  conversion_alerts: (k) => k === 'goal_silent' || k === 'form_zero_completions',
};

/** Spec §9.2: a strong measurement-fault headline, or an attached alert that means collection stopped. */
export function isImmediate(d: Diagnosis, evidence: DiagnosticEvidence[]): boolean {
  if (d.headline === 'measurement_fault' && headlineSupport(d) === 'strong') return true;
  return evidence.some((e) => e.kind === 'existing_alert' && (IMMEDIATE_ALERTS[e.source]?.(e.subject.value) ?? false));
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v as Record<string, unknown>).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Identity of a diagnosis for §8.1 history: a new row is appended only when this changes. */
export function diagnosisKey(x: { headline: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[]; rulesVersion: string }): string {
  return canonical({ headline: x.headline, hypotheses: x.hypotheses, evidence: x.evidence, rulesVersion: x.rulesVersion });
}
