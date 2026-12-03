// supabase/functions/_shared/privacy-intel/differences.ts
// Spec 2026-12-02 §4.3: comparison classes with no suggested winner. A difference is "expected" only when a catalogued
// rule below explains it (each with source + checked date); everything else that is not a configuration mismatch is a
// conflict. Drafts never pick between values. Documented renewal behaviour is not a rule yet: the probe does not record
// first-set vs renewed expiry until PR 4. Erasable TS only.
import type { FactContext, SourceKind } from './attributes.ts';

export const DIFFERENCE_RULES_VERSION = '2026.12.03-1';
const DAY = 86_400;

export interface DifferenceRule {
  id: string; attribute: 'lifetime'; engines: readonly string[]; setBy: 'http' | 'js' | null; capSeconds: number;
  reason: string; source: { title: string; ref: string; checked: string };
}

export const DIFFERENCE_RULES: readonly DifferenceRule[] = [
  { id: 'chrome.cookie_max_age_400d', attribute: 'lifetime', engines: ['chromium'], setBy: null, capSeconds: 400 * DAY,
    reason: 'Chromium browsers cap cookie expiry at 400 days from when the cookie is set (Chrome 104, August 2022).',
    source: { title: 'Chrome for Developers: Cookie Expires and Max-Age attributes now have upper limit', ref: 'https://developer.chrome.com/blog/cookie-max-age-expires', checked: '2026-12-03' } },
  { id: 'safari.js_cookie_7d', attribute: 'lifetime', engines: ['webkit'], setBy: 'js', capSeconds: 7 * DAY,
    reason: 'Safari (ITP 2.1) caps persistent cookies set by script (document.cookie) at seven days.',
    source: { title: 'WebKit: Intelligent Tracking Prevention 2.1', ref: 'https://webkit.org/blog/8613/intelligent-tracking-prevention-2-1/', checked: '2026-12-03' } },
];

export interface FactSide {
  sourceKind: SourceKind | 'documented'; subjectKey: string; attribute: string; value: unknown; context: FactContext;
  setBy?: 'http' | 'js' | null;
}
export type ComparisonClass = 'match' | 'expected_difference' | 'configuration_mismatch' | 'conflict' | 'not_comparable';
export interface Comparison {
  class: ComparisonClass; reason: string | null; ruleId: string | null; source: DifferenceRule['source'] | null;
  values: [{ sourceKind: FactSide['sourceKind']; value: unknown }, { sourceKind: FactSide['sourceKind']; value: unknown }];
}

const OBSERVED = new Set(['observed_test', 'observed_traffic']);
const STATED = new Set(['configured', 'customer_declared']);

// Browser names arrive in any case and as product or engine ('Chrome', 'chromium'); caps belong to the engine.
const ENGINE_ALIASES: Readonly<Record<string, string>> = {
  chrome: 'chromium', chromium: 'chromium', edge: 'chromium', opera: 'chromium', brave: 'chromium',
  safari: 'webkit', webkit: 'webkit', firefox: 'gecko', gecko: 'gecko',
};
function engineOf(browser: string | undefined): string | undefined {
  if (browser === undefined) return undefined;
  const name = browser.trim().toLowerCase();
  return ENGINE_ALIASES[name] ?? name;
}

// A field set on both sides with different values = different context (§4.2: context is part of identity). With
// `oneSided`, a field set on one side only also counts: two observations whose context is partly unknown are not the
// same test, while a documented value simply has no context.
function differentContext(a: FactContext, b: FactContext, oneSided = false): boolean {
  const differs = (x: unknown, y: unknown) => (x !== undefined && y !== undefined) ? x !== y : oneSided && x !== y;
  return differs(a.market, b.market) || differs(a.consent_state, b.consent_state)
    || differs(engineOf(a.environment?.browser), engineOf(b.environment?.browser)) || differs(a.environment?.test_location, b.environment?.test_location)
    || differs(a.period?.from, b.period?.from) || differs(a.period?.to, b.period?.to);
}

const isSeconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function sameValue(x: unknown, y: unknown, duration: boolean): boolean {
  // Clock skew between observation and documentation: 1 % of the longer lifetime, at least 60 s, at most one day.
  if (duration && isSeconds(x) && isSeconds(y)) return Math.abs(x - y) <= Math.max(60, Math.min(DAY, 0.01 * Math.max(x, y)));
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && JSON.stringify([...x].sort()) === JSON.stringify([...y].sort());
  return JSON.stringify(x) === JSON.stringify(y);
}

function ruleFor(observed: FactSide, stated: FactSide): DifferenceRule | null {
  if (observed.sourceKind !== 'observed_test' || !isSeconds(observed.value) || !isSeconds(stated.value)) return null;
  const engine = engineOf(observed.context.environment?.browser);
  return DIFFERENCE_RULES.find((r) => r.attribute === observed.attribute && !!engine && r.engines.includes(engine)
    && (r.setBy === null || r.setBy === observed.setBy)
    && (stated.value as number) > r.capSeconds && sameValue(observed.value, r.capSeconds, true)) ?? null;
}

export function compareFacts(a: FactSide, b: FactSide): Comparison {
  const values: Comparison['values'] = [{ sourceKind: a.sourceKind, value: a.value }, { sourceKind: b.sourceKind, value: b.value }];
  const out = (cls: ComparisonClass, reason: string | null = null, rule: DifferenceRule | null = null): Comparison =>
    ({ class: cls, reason, ruleId: rule?.id ?? null, source: rule?.source ?? null, values });
  if (a.subjectKey !== b.subjectKey || a.attribute !== b.attribute) return out('not_comparable', 'different_subject');
  if (differentContext(a.context, b.context)) return out('not_comparable', 'different_context');
  const duration = a.attribute === 'lifetime' || a.attribute === 'retention';
  if (sameValue(a.value, b.value, duration)) return out('match');
  const aObserved = OBSERVED.has(a.sourceKind), bObserved = OBSERVED.has(b.sourceKind);
  if (aObserved && bObserved && differentContext(a.context, b.context, true)) return out('not_comparable', 'different_context');
  if (aObserved !== bObserved) {
    const [observed, stated] = aObserved ? [a, b] : [b, a];
    const rule = ruleFor(observed, stated);
    if (rule) return out('expected_difference', rule.reason, rule);
    if (STATED.has(stated.sourceKind)) return out('configuration_mismatch');
  }
  return out('conflict');
}

/** Usable in a draft sentence (both values and the reason are stated for an expected difference). */
export const inDraft = (c: Comparison): boolean => c.class === 'match' || c.class === 'expected_difference';
/** Goes to Open items as a finding or owner question. */
export const openItem = (c: Comparison): boolean => c.class === 'configuration_mismatch' || c.class === 'conflict';
