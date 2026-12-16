// Measurement Intelligence evidence (spec 2026-12-16-measurement-intelligence-design.md §6): one shape for every fact
// the diagnosis, the incident card, the tools and the AI text use. No imports: the dashboard, the Edge Functions and
// the tests import this file directly.

export const EVIDENCE_SCHEMA_VERSION = 2;

/** Which piece of CortIQ produced a signal (§7.2). series.ts reads this union. */
export const COLLECTORS = ['tracker', 'aggregate_beacon', 'banner', 'server_adapter', 'import'] as const;
export type Collector = typeof COLLECTORS[number];

/**
 * Rules whose evidence observes the CortIQ collector itself (§6, §9): only these may set `direct: true`, and only
 * direct evidence can make an incident `confirmed`. A Tracking Check finding is direct only when its status is
 * 'fail'; PR 2 adds keys as it maps them.
 */
export const DIRECT_EVIDENCE_RULES = ['uptime.down', 'uptime.snippet_missing', 'import.failed',
  'tracking_check.tags.expected'] as const;

export const EVIDENCE_KINDS = [
  'series_anomaly', 'sibling_signal_steady', 'sibling_signal_moved', 'breakdown_concentration', 'breakdown_spread',
  'existing_alert', 'health_check', 'setting_change', 'snippet_version_change', 'import_run',
  'external_source_moved', 'external_source_steady', 'bot_signal', 'coverage_gap', 'tracking_check_finding',
] as const;
export type EvidenceKind = typeof EVIDENCE_KINDS[number];

export const EVIDENCE_LEVELS = ['observed', 'configuration', 'inferred'] as const;
export type EvidenceLevel = typeof EVIDENCE_LEVELS[number];
export const EVIDENCE_CONFIDENCE = ['confirmed', 'suspected', 'possible'] as const;
export type EvidenceConfidence = typeof EVIDENCE_CONFIDENCE[number];

export interface DiagnosticEvidence {
  id: string;                    // stable within an incident: e1, e2, …
  kind: EvidenceKind;
  source: string;                // table, check key or external source ('ga4', 'gsc', 'tracking_check', …)
  subject: {
    metric?: string; dimension?: string; value?: string; goalId?: string; formId?: string;
    collector?: Collector; page?: string; checkKey?: string;
  };
  period: { from: string; to: string };          // site days
  observed?: number | null;      // null = not measured, never 0
  expected?: { median: number; low: number; high: number } | null;
  level: EvidenceLevel;
  confidence: EvidenceConfidence;
  ruleId: string;                // which rule produced it
  rulesVersion: string;          // DIAGNOSIS_RULES_VERSION
  refs?: { table: string; id: string }[];        // alert row, change row, tracking check run
  direct?: boolean;              // see DIRECT_EVIDENCE_RULES
}

const SUBJECT_KEYS = ['metric', 'dimension', 'value', 'goalId', 'formId', 'collector', 'page', 'checkKey'];
// A site path only: no scheme/host, query or fragment can carry an ID or an email.
const isPage = (s: string) => s.startsWith('/') && !/[?#]/.test(s);
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
// A real calendar day (rejects 2026-02-30): the parts must survive a round trip through Date.UTC.
const isDay = (s: unknown): s is string => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** Shape check for evidence read back from the database or produced by a rule. Inferred evidence is never confirmed. */
export function isDiagnosticEvidence(x: unknown): x is DiagnosticEvidence {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const e = x as Record<string, unknown>;
  if (typeof e.id !== 'string' || !/^e\d+$/.test(e.id)) return false;
  if (!(EVIDENCE_KINDS as readonly string[]).includes(e.kind as string)) return false;
  if (typeof e.source !== 'string' || e.source === '') return false;
  if (!e.subject || typeof e.subject !== 'object' || Array.isArray(e.subject)) return false;
  for (const [k, v] of Object.entries(e.subject)) {
    if (!SUBJECT_KEYS.includes(k) || typeof v !== 'string' || v === '') return false;
    if (k === 'collector' && !(COLLECTORS as readonly string[]).includes(v)) return false;
    if (k === 'page' && !isPage(v)) return false;
  }
  const p = e.period as { from?: unknown; to?: unknown } | undefined;
  if (!p || typeof p !== 'object' || !isDay(p.from) || !isDay(p.to) || p.from > p.to) return false;
  if (e.observed !== undefined && e.observed !== null && !isNum(e.observed)) return false;
  if (e.expected !== undefined && e.expected !== null) {
    const r = e.expected as Record<string, unknown>;
    if (!isNum(r.median) || !isNum(r.low) || !isNum(r.high) || r.low > r.high) return false;
  }
  if (!(EVIDENCE_LEVELS as readonly string[]).includes(e.level as string)) return false;
  if (!(EVIDENCE_CONFIDENCE as readonly string[]).includes(e.confidence as string)) return false;
  if (e.level === 'inferred' && e.confidence === 'confirmed') return false;
  if (typeof e.ruleId !== 'string' || e.ruleId === '' || typeof e.rulesVersion !== 'string' || e.rulesVersion === '') return false;
  if (e.refs !== undefined) {
    if (!Array.isArray(e.refs)) return false;
    for (const r of e.refs) if (!r || typeof r.table !== 'string' || typeof r.id !== 'string') return false;
  }
  if (e.direct !== undefined) {
    if (typeof e.direct !== 'boolean') return false;
    if (e.direct && (e.level !== 'observed' || e.confidence !== 'confirmed'
      || !(DIRECT_EVIDENCE_RULES as readonly string[]).includes(e.ruleId as string))) return false;
  }
  return true;
}
