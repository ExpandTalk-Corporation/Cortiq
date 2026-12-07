// Small helpers shared by every handler. Moved verbatim from the legacy mcp-server/index.ts.
import type { ToolContext } from '../types.ts';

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
