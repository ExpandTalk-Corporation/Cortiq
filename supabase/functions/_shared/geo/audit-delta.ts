// Comparison between two AI Visibility audits of the same URL (spec 2026-12-23-ai-visibility-schema-crawl-delta-design.md).
// Only runs with the same score model version and the same mode (site vs page) are compared: anything else would mix
// two different measures. No imports, so the dashboard bundle stays free of the fetch code.
// Copy says "changed since the previous audit": a score change is a change in what this audit measures.

export interface DeltaRecommendation { key?: string; priority: string; category: string; issue: string; section?: string }

export interface DeltaAudit {
  url: string;
  created_at: string;
  score_version: number | null;
  overall_score: number;
  content_score: number;
  technical_score: number;
  schema_score: number;
  crawler_score: number;
  freshness_score: number;
  citability_score: number | null;
  citability_details?: { reliable?: boolean } | null;
  findings?: Record<string, unknown> | null;
  recommendations: DeltaRecommendation[];
}

export type AuditMode = 'site' | 'page';

export function auditMode(a: Pick<DeltaAudit, 'findings'>): AuditMode {
  const scope = a.findings?.scope as { mode?: string } | undefined;
  return scope?.mode === 'site' ? 'site' : 'page';
}

export type PreviousAudit<T> =
  | { status: 'comparable'; previous: T }
  | { status: 'other_version'; previous: T }
  | { status: 'none' };

/** The latest earlier audit of the same URL and mode; comparable only when the score model version matches too. */
export function previousAudit<T extends DeltaAudit>(history: T[], current: T): PreviousAudit<T> {
  const t = Date.parse(current.created_at);
  const earlier = history
    .filter((a) => a.url === current.url && Date.parse(a.created_at) < t && auditMode(a) === auditMode(current))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (!earlier.length) return { status: 'none' };
  const same = earlier.find((a) => (a.score_version ?? 1) === (current.score_version ?? 1));
  return same ? { status: 'comparable', previous: same } : { status: 'other_version', previous: earlier[0] };
}

export interface ScoreChange { label: string; before: number; after: number; diff: number }

export interface AuditDelta {
  previousAt: string;
  scores: ScoreChange[];
  /** In the previous audit, not in this one. */
  resolved: DeltaRecommendation[];
  /** In this audit, not in the previous one. */
  added: DeltaRecommendation[];
  /** In both. */
  stillOpen: number;
}

/** Matched on key + section, so a changed count inside an issue text is the same item; keyless (legacy) rows on the text. */
export const recIdentity = (r: DeltaRecommendation) => `${r.key ?? `issue:${r.issue}`}|${r.section ?? ''}`;

const citabilityScored = (a: DeltaAudit) => a.citability_score != null && a.citability_details?.reliable !== false;

export function compareAudits(previous: DeltaAudit, current: DeltaAudit): AuditDelta {
  const pairs: Array<[string, number, number]> = [
    ['GEO Score', previous.overall_score, current.overall_score],
    ...(citabilityScored(previous) && citabilityScored(current)
      ? [['Citability', previous.citability_score as number, current.citability_score as number] as [string, number, number]]
      : []),
    ['Content', previous.content_score, current.content_score],
    ['Technical', previous.technical_score, current.technical_score],
    ['Schema', previous.schema_score, current.schema_score],
    ['AI access', previous.crawler_score, current.crawler_score],
    ['Freshness', previous.freshness_score, current.freshness_score],
  ];
  const before = new Map(previous.recommendations.map((r) => [recIdentity(r), r]));
  const after = new Map(current.recommendations.map((r) => [recIdentity(r), r]));
  return {
    previousAt: previous.created_at,
    scores: pairs.map(([label, b, a]) => ({ label, before: b, after: a, diff: a - b })),
    resolved: [...before].filter(([id]) => !after.has(id)).map(([, r]) => r),
    added: [...after].filter(([id]) => !before.has(id)).map(([, r]) => r),
    stillOpen: [...after.keys()].filter((id) => before.has(id)).length,
  };
}

/** "+4", "−3", "±0" for a score change. */
export const formatDiff = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${Math.abs(d)}` : '±0');

export interface AuditRow {
  url: string;
  created_at: string;
  score_version: number | null;
  overall_score: number;
  /** findings.scope.mode ('site' on site-mode audits). */
  mode?: string | null;
}

/** Overall-score change per URL for the "Audited pages" table: null when there is no earlier run with the same version and mode. */
export function overallChangeByUrl(rows: AuditRow[]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const latest = new Map<string, AuditRow>();
  const modeOf = (r: AuditRow): AuditMode => (r.mode === 'site' ? 'site' : 'page');
  for (const row of [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
    const head = latest.get(row.url);
    if (!head) { latest.set(row.url, row); out.set(row.url, null); continue; }
    if (out.get(row.url) !== null) continue;
    if ((row.score_version ?? 1) === (head.score_version ?? 1) && modeOf(row) === modeOf(head)) out.set(row.url, head.overall_score - row.overall_score);
  }
  return out;
}
