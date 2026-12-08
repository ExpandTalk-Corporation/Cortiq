// Small helpers shared by every handler. Moved verbatim from the legacy mcp-server/index.ts.
import type { ToolContext } from '../types.ts';

// Row cap for every readAll in a handler (M10): readAll's own default is 100,000 rows, too much for one call.
export const MAX_ROWS = 20_000;

function defaultSince(): string {
  const d = new Date();
  d.setDate(d.getDate() - 7);
  return d.toISOString().split('T')[0];
}

function defaultUntilExclusive(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().split('T')[0];
}

function parseWindow(input: { since?: string; until?: string }): { since: string; until: string } {
  return {
    since: input.since ?? defaultSince(),
    until: input.until ?? defaultUntilExclusive(),
  };
}

function avg(arr: number[]): number {
  return arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
}

function pct(a: number, b: number): number {
  return b > 0 ? Math.round((a / b) * 1000) / 10 : 0;
}

export { parseWindow, pct, defaultSince, defaultUntilExclusive, avg };            // moved verbatim
export const limitOf = (input: Record<string, unknown>, fallback = 15): number =>
  typeof input.limit === 'number' ? input.limit : fallback;
export function windowOf(input: Record<string, unknown>) { return parseWindow(input as { since?: string; until?: string }); }
export type { ToolContext };

// F4: a handler may treat a read as "feature not available" only when the table itself is missing —
// never for any other DB error (permission, timeout, bad filter, ...), which must always throw.
// 42P01 is Postgres' own "relation does not exist"; PGRST205 is PostgREST's "could not find the table
// in the schema cache" (same situation, from the API layer instead of the database).
export function isMissingTableError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === '42P01' || code === 'PGRST205';
}
