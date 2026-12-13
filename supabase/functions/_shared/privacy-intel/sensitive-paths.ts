// supabase/functions/_shared/privacy-intel/sensitive-paths.ts
// Spec 2026-12-12 §3.3: the customer's decisions on sensitive pages (site_sensitive_paths). A pattern is a path that
// starts with "/": a trailing "/" matches that path and everything under it, "*" matches one or more characters
// other than "/", anything else matches the path exactly (trailing slash and case ignored). Erasable TS only.
import type { Art9Category } from './sensitivity-terms.ts';

export type DecisionStatus = 'suggested' | 'confirmed' | 'rejected';
export interface SensitivePathDecision { pattern: string; category: Art9Category; status: DecisionStatus }
export const MAX_PATTERN_LENGTH = 200;
const MAX_WILDCARDS = 3;

export function normalisePathPattern(input: string): string | null {
  const cut = input.trim().split(/[?#]/)[0].toLowerCase().replace(/\/{2,}/g, '/');
  if (!cut.startsWith('/') || /\s/.test(cut) || cut.length > MAX_PATTERN_LENGTH) return null;
  if ((cut.match(/\*/g) ?? []).length > MAX_WILDCARDS) return null;
  return cut;
}

const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

export function matchesPathPattern(pattern: string, path: string): boolean {
  const p = pattern.toLowerCase();
  const target = trimSlash(path.split(/[?#]/)[0].toLowerCase());
  const prefix = p.length > 1 && p.endsWith('/');
  const body = escape(trimSlash(p)).replace(/\*/g, '[^/]+');
  if (p === '/') return true;
  return new RegExp(prefix ? `^${body}(?:/.*)?$` : `^${body}$`).test(target);
}

export function decisionsFor(path: string, decisions: readonly SensitivePathDecision[]): SensitivePathDecision[] {
  return decisions.filter((d) => matchesPathPattern(d.pattern, path)).sort((a, b) => b.pattern.length - a.pattern.length);
}
