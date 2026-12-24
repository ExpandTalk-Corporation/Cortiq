// Small helpers shared by every handler. Moved verbatim from the legacy mcp-server/index.ts.
import type { ToolContext } from '../types.ts';
import { readAll } from '../../read-all.ts';
import { addDays, dayInZone, DEFAULT_TIME_ZONE, normalizeTimeZone, todayInZone, windowInZone } from '../../site-time.ts';

// Row cap for every readAll in a handler (M10): readAll's own default is 100,000 rows, too much for one call.
export const MAX_ROWS = 20_000;

/** readAll with the caller's row cap (ctx.maxRows, else MAX_ROWS). A read that reaches the cap is reported through
 *  ctx.partial, so a capped count is never returned as if it were complete. */
export async function readRows(ctx: Pick<ToolContext, 'maxRows' | 'partial'>, build: Parameters<typeof readAll>[0]): ReturnType<typeof readAll> {
  const max = ctx.maxRows ?? MAX_ROWS;
  const res = await readAll(build, max);
  if ((res.data?.length ?? 0) >= max) ctx.partial?.(max);
  return res;
}

/** Adds the "not complete" marker to a result whose reads reached the cap. */
export function markPartial(result: unknown, max: number | null): unknown {
  if (max === null || !result || typeof result !== 'object') return result;
  return { ...result, partial: true, partial_note: `The period has more than ${max} rows, so these figures cover only a part of it. Ask for a shorter period.` };
}

// Tool windows follow the site's report time zone (sites.timezone, spec 2026-12-04-site-timezone-design.md),
// with the same semantics as ai-assistant: a bare YYYY-MM-DD is local midnight, the default window is the last
// 7 local days plus today, and `until` is exclusive. One copy of the date logic: _shared/site-time.ts.
export interface ToolWindow {
  since: string;        // first instant (UTC ISO) — for timestamp columns
  until: string;        // exclusive end instant (UTC ISO)
  sinceDay: string;     // first local day (YYYY-MM-DD) — for date columns and day buckets
  untilDay: string;     // exclusive end local day
  timeZone: string;
}

function parseWindow(input: { since?: string; until?: string }, tz: string = DEFAULT_TIME_ZONE, now: Date = new Date()): ToolWindow {
  const timeZone = normalizeTimeZone(tz);
  const today = todayInZone(timeZone, now);
  // MCP input is YYYY-MM-DD only (input.ts); a timestamp would be cut to its local day.
  const day = (v: string | undefined, fallback: string) => (v ? (v.length === 10 ? v : dayInZone(v, timeZone)) : fallback);
  const sinceDay = day(input.since, addDays(today, -7));
  const untilDay = day(input.until, addDays(today, 1));
  const { since, until } = windowInZone(sinceDay, untilDay, timeZone, now);
  return { since, until, sinceDay, untilDay, timeZone };
}

function avg(arr: number[]): number {
  return arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

function pct(a: number, b: number): number {
  return b > 0 ? Math.round((a / b) * 1000) / 10 : 0;
}

/** Sort comparator: oldest page view first. */
export const byViewedAt = (a: Record<string, unknown>, b: Record<string, unknown>): number =>
  Date.parse(String(a.viewed_at)) - Date.parse(String(b.viewed_at));

export { parseWindow, pct, avg };
// Pure day helpers for handlers (tool files import only common.ts; site-time's client lookup stays in the pipeline).
export { addDays, dayInZone };
export const limitOf = (input: Record<string, unknown>, fallback = 15): number =>
  typeof input.limit === 'number' ? input.limit : fallback;
/** The tool's window in the site's zone. `ctx.timeZone` is set by the pipeline; a context without one is UTC. */
export function windowOf(input: Record<string, unknown>, ctx?: Pick<ToolContext, 'now'> & { timeZone?: string }): ToolWindow {
  return parseWindow(input as { since?: string; until?: string }, ctx?.timeZone, ctx?.now);
}
export type { ToolContext };

// F4: a handler may treat a read as "feature not available" only when the table itself is missing —
// never for any other DB error (permission, timeout, bad filter, ...), which must always throw.
// 42P01 is Postgres' own "relation does not exist"; PGRST205 is PostgREST's "could not find the table
// in the schema cache" (same situation, from the API layer instead of the database).
export function isMissingTableError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === '42P01' || code === 'PGRST205';
}
