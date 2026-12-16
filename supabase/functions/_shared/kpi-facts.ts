// Facts for the yearly KPI insights (generate-kpi-insights). Every number comes from get_kpi_monthly
// (CortIQ first-party sessions), read server-side for the year and the year before; nothing the client
// sends reaches the prompt. The model cites these facts as {{mN}} (see insight-facts.ts).
import type { Fact } from './insight-facts.ts';

export interface KpiMonthRow {
  month: string;              // 'YYYY-MM'
  sessions: number | null;
  unique_users: number | null;
  page_views: number | null;
  avg_duration: number | null; // seconds
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SOURCE = 'get_kpi_monthly (CortIQ first-party sessions)';
const round1 = (n: number) => Math.round(n * 10) / 10;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const pad = (n: number) => String(n).padStart(2, '0');

function monthEnd(year: number, month: number): string {
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
}

function byMonth(rows: KpiMonthRow[], year: number): Map<number, KpiMonthRow> {
  const out = new Map<number, KpiMonthRow>();
  for (const r of rows ?? []) {
    const m = /^(\d{4})-(\d{2})/.exec(String(r?.month ?? ''));
    if (!m || Number(m[1]) !== year) continue;
    const month = Number(m[2]);
    if (month >= 1 && month <= 12) out.set(month, r);
  }
  return out;
}

export function kpiRange(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export function buildKpiFacts(year: number, current: KpiMonthRow[], previous: KpiMonthRow[]): Fact[] {
  const facts: Fact[] = [];
  const add = (f: Omit<Fact, 'id'>) => { facts.push({ id: `m${facts.length + 1}`, ...f }); };
  const cur = byMonth(current, year);
  const prev = byMonth(previous, year - 1);
  const yearPeriod = kpiRange(year);
  const prevPeriod = kpiRange(year - 1);

  const total = (rows: Map<number, KpiMonthRow>, field: keyof KpiMonthRow) =>
    [...rows.values()].reduce((s, r) => s + num(r[field]), 0);
  const sessions = total(cur, 'sessions');
  const prevSessions = total(prev, 'sessions');

  add({ label: `Sessions, whole year`, value: sessions, unit: 'count', source: SOURCE, period: yearPeriod, formula: 'sum of monthly sessions', rows: cur.size });
  add({ label: `Page views, whole year`, value: total(cur, 'page_views'), unit: 'count', source: SOURCE, period: yearPeriod, formula: 'sum of monthly page views', rows: cur.size });
  add({ label: `Unique visitors, sum of monthly counts (a visitor active in two months counts twice)`, value: total(cur, 'unique_users'), unit: 'count', source: SOURCE, period: yearPeriod, formula: 'sum of monthly distinct visitors', rows: cur.size });
  if (prevSessions > 0) {
    add({ label: `Sessions, whole previous year`, value: prevSessions, unit: 'count', source: SOURCE, period: prevPeriod, formula: 'sum of monthly sessions', rows: prev.size });
    if (sessions > 0) {
      add({ label: `Sessions, change from previous year`, value: round1((100 * (sessions - prevSessions)) / prevSessions), unit: 'percent', source: SOURCE, period: yearPeriod, formula: '(year - previous year) / previous year', rows: cur.size + prev.size });
    }
  }

  for (let month = 1; month <= 12; month++) {
    const c = cur.get(month);
    const p = prev.get(month);
    const s = num(c?.sessions);
    const ps = num(p?.sessions);
    if (s <= 0 && ps <= 0) continue;
    const name = MONTHS[month - 1];
    const period = { from: `${year}-${pad(month)}-01`, to: monthEnd(year, month) };
    add({ label: `${name}: sessions`, value: s, unit: 'count', source: SOURCE, period, formula: 'count(tracking_sessions)', rows: s });
    if (s > 0) {
      add({ label: `${name}: page views`, value: num(c?.page_views), unit: 'count', source: SOURCE, period, formula: 'sum(page_count)', rows: s });
      add({ label: `${name}: unique visitors`, value: num(c?.unique_users), unit: 'count', source: SOURCE, period, formula: 'count(distinct visitor)', rows: s });
      add({ label: `${name}: average session duration`, value: Math.round(num(c?.avg_duration)), unit: 'seconds', source: SOURCE, period, formula: 'avg(session duration)', rows: s });
    }
    if (ps > 0) {
      add({ label: `${name} previous year: sessions`, value: ps, unit: 'count', source: SOURCE, period: { from: `${year - 1}-${pad(month)}-01`, to: monthEnd(year - 1, month) }, formula: 'count(tracking_sessions)', rows: ps });
      if (s > 0) add({ label: `${name}: sessions, change from same month previous year`, value: round1((100 * (s - ps)) / ps), unit: 'percent', source: SOURCE, period, formula: '(month - same month previous year) / same month previous year', rows: s + ps });
    }
  }
  return facts;
}

export const KPI_INSIGHT_TYPES = ['Warning', 'Opportunity', 'Trend', 'Seasonal'] as const;
