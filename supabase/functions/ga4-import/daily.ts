// GA4 report rows → one row per GA4 day, event, source/medium, device and masked page path
// (spec 2026-12-16 §4). Pure: ga4-import and the foundation tests import it.
import { cleanPath, cleanText } from '../_shared/aggregate.js';

/** Rows per runReport page, and the most pages one import reads. */
export const PAGE_SIZE = 10_000;
export const MAX_PAGES = 5;

export interface DailyRow {
  day: string;
  event_name: string;
  source_medium: string;
  device: string;
  page_path: string;
  conversions: number;
  event_count: number;
}

/** GA4 'YYYYMMDD' → 'YYYY-MM-DD' (a vendor day in the property's time zone), or null. */
export function ga4Day(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** GA4 pagePath without query string, ID-like segments masked as ':id'. */
export function maskedPath(pagePath: string): string {
  try {
    return cleanPath(new URL(pagePath || '/', 'https://ga4.invalid'));
  } catch {
    return '/';
  }
}

/**
 * Dimensions in request order: date, pagePath, eventName, sessionSourceMedium, deviceCategory.
 * Metrics: eventCount, conversions. Rows without conversions, outside the range or with an empty or
 * identifying event name are dropped; identifying source/medium text becomes ''.
 */
// deno-lint-ignore no-explicit-any
export function dailyRows(reportRows: any[], range: { startDate: string; endDate: string }): DailyRow[] {
  const out = new Map<string, DailyRow>();
  // GA4 returns one row per dimension tuple; a repeat can only be the same row on two pages.
  const seen = new Set<string>();
  for (const row of reportRows) {
    // deno-lint-ignore no-explicit-any
    const dims: string[] = (row?.dimensionValues ?? []).map((v: any) => String(v?.value ?? ''));
    const raw = dims.join('');
    if (seen.has(raw)) continue;
    seen.add(raw);
    // deno-lint-ignore no-explicit-any
    const metrics: string[] = (row?.metricValues ?? []).map((v: any) => String(v?.value ?? '0'));
    const [date = '', pagePath = '', eventName = '', sourceMedium = '', device = ''] = dims;
    const day = ga4Day(date);
    const conversions = Number(metrics[1]);
    if (!day || day < range.startDate || day > range.endDate || !(conversions > 0)) continue;
    const event = eventName === '(not set)' ? '' : cleanText(eventName, 200);
    if (!event) continue;

    const r: DailyRow = {
      day,
      event_name: event,
      source_medium: cleanText(sourceMedium, 200),
      device: cleanText(device, 50),
      page_path: maskedPath(pagePath),
      conversions: 0,
      event_count: 0,
    };
    const key = [r.day, r.event_name, r.source_medium, r.device, r.page_path].join('\u001f');
    const acc = out.get(key) ?? r;
    acc.conversions += conversions;
    acc.event_count += Math.max(0, Math.trunc(Number(metrics[0])) || 0);
    out.set(key, acc);
  }
  return [...out.values()];
}

/**
 * The last GA4 day a truncated report holds completely: the day before the last day read (rows are sorted by
 * date, so the last day may be cut off). Null for a complete report, so the whole range is replaced.
 */
// deno-lint-ignore no-explicit-any
export function completeThrough(reportRows: any[], truncated: boolean): string | null {
  if (!truncated) return null;
  let last: string | null = null;
  for (const row of reportRows) {
    const day = ga4Day(String(row?.dimensionValues?.[0]?.value ?? ''));
    if (day && (!last || day > last)) last = day;
  }
  if (!last) return null;
  const d = new Date(`${last}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  // A GA4 date (YYYY-MM-DD) minus one calendar day, not a timestamp cut to a UTC day.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/**
 * p_through for replace_external_conversions: null for a complete report; for a truncated one the last complete
 * day, or the day before the range when no day was read in full (so the RPC deletes nothing).
 */
// deno-lint-ignore no-explicit-any
export function replaceThrough(reportRows: any[], truncated: boolean, startDate: string): string | null {
  if (!truncated) return null;
  const through = completeThrough(reportRows, true);
  if (through) return through;
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  // A GA4 date minus one calendar day, not a timestamp cut to a UTC day.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Reads runReport pages by offset until GA4 has no more rows, at most MAX_PAGES. */
// deno-lint-ignore no-explicit-any
export async function fetchAllPages(fetchPage: (offset: number) => Promise<any>): Promise<{ rows: any[]; truncated: boolean }> {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchPage(page * PAGE_SIZE);
    // deno-lint-ignore no-explicit-any
    const got: any[] = res?.rows ?? [];
    total = Number(res?.rowCount ?? got.length) || 0;
    rows.push(...got);
    if (got.length < PAGE_SIZE || rows.length >= total) return { rows, truncated: false };
  }
  return { rows, truncated: rows.length < total };
}
