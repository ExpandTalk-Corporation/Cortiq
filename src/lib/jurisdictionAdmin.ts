// Compliance Center (platform admins, read-only): the rule pack per market x purpose, the shadow outcome
// from jurisdiction_decisions_daily and the collectors that do not call the gate yet.
// Pure; no '@/' imports (tested directly). CortIQ's technical defaults, not legal advice.
import { BASELINE, MARKETS, PACK, PRODUCTION_STATUSES, PURPOSES, marketOf } from './jurisdiction.ts';
import type { Market, Outcome, Purpose, RuleStatus } from './jurisdiction.ts';

export { NOT_YET_WIRED, WIRED_COLLECTORS } from '../../supabase/functions/_shared/jurisdiction-collectors.ts';
export type { UnwiredCollector } from '../../supabase/functions/_shared/jurisdiction-collectors.ts';

export interface MatrixRule {
  id: string;
  version: number;
  status: RuleStatus;
  outcome: Outcome;
  /** Applies on customer sites (approved_internal or reviewed_counsel). */
  production: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  reviewDue: string | null;
  /** Most recent `checked` date among the rule's sources. */
  sourcesChecked: string | null;
  sourceCount: number;
  uncertaintyCount: number;
}

export interface MatrixCell {
  market: Market;
  purpose: Purpose;
  rules: MatrixRule[];
  /** Outcome on customer sites today: no production rule = the opt-in baseline. */
  effective: Outcome;
  baseline: boolean;
}

export function rulesMatrix(): MatrixCell[] {
  const cells: MatrixCell[] = [];
  for (const market of MARKETS) {
    for (const purpose of PURPOSES) {
      const rules: MatrixRule[] = PACK.rules
        .filter((r) => r.markets.includes(market) && r.purposes.includes(purpose))
        .map((r) => {
          const checked = r.sources.map((s) => s.checked).sort();
          return {
            id: r.id, version: r.version, status: r.status, outcome: r.outcome,
            production: PRODUCTION_STATUSES.includes(r.status),
            approvedBy: r.approval?.approvedBy ?? null, approvedAt: r.approval?.approvedAt ?? null,
            reviewDue: r.approval?.reviewDue ?? null,
            sourcesChecked: checked.length ? checked[checked.length - 1] : null,
            sourceCount: r.sources.length, uncertaintyCount: r.uncertainties.length,
          };
        });
      const prod = rules.find((r) => r.production);
      cells.push({ market, purpose, rules, effective: prod ? prod.outcome : BASELINE[purpose], baseline: !prod });
    }
  }
  return cells;
}

/** The decision log keeps the country only, so US and Canada cannot be split into their sub-markets. */
export function marketsForCountry(country: string): Market[] | null {
  if (country === '') return null;
  if (country === 'US') return ['us_ca', 'us_other'];
  if (country === 'CA') return ['ca_qc', 'ca_other'];
  const m = marketOf(country, '');
  return m ? [m] : null;
}

export interface ShadowRow {
  fn: string;
  purpose: string;
  country: string;
  decisions: number;
  /** Shadow decisions that would drop the data if enforcement were switched on. */
  wouldStop: number;
  /** Dropped already: the customer's own Off, or a function listed in JURISDICTION_ENFORCE. */
  enforcedDrops: number;
  sites: number;
}

export interface TestSite { siteId: string; domain: string; flaggedAt: string; note: string | null }

export interface AdminOverview {
  from: string;
  days: number;
  shadow: ShadowRow[];
  testSites: TestSite[];
  totals: { decisions: number; wouldStop: number; enforcedDrops: number };
}

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function parseAdminOverview(raw: unknown): AdminOverview {
  const r = (raw ?? {}) as Record<string, any>;
  const shadow = arr(r.shadow).map((s) => ({
    fn: String(s.fn ?? ''), purpose: String(s.purpose ?? ''), country: String(s.country ?? ''),
    decisions: num(s.decisions), wouldStop: num(s.would_stop), enforcedDrops: num(s.enforced_drops), sites: num(s.sites),
  }));
  return {
    from: String(r.from ?? ''),
    days: num(r.days),
    shadow,
    testSites: arr(r.test_sites).map((t) => ({
      siteId: String(t.site_id ?? ''), domain: String(t.domain ?? ''), flaggedAt: String(t.flagged_at ?? ''),
      note: typeof t.note === 'string' ? t.note : null,
    })),
    totals: shadow.reduce(
      (t, s) => ({ decisions: t.decisions + s.decisions, wouldStop: t.wouldStop + s.wouldStop, enforcedDrops: t.enforcedDrops + s.enforcedDrops }),
      { decisions: 0, wouldStop: 0, enforcedDrops: 0 },
    ),
  };
}
