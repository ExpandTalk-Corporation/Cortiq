// supabase/functions/_shared/privacy-intel/observation-classes.ts
// Spec 2026-12-12 §2.1, §4.2: one Tracking Check page, per consent state, → classed observations with evidence and
// CortIQ's technical risk level. Evidence holds host, sanitised endpoint path, parameter names, cookie/storage names,
// matched term and category — never a cookie, storage or query value (PI spec §11.3). Inputs the probe may lack
// (title, h1, lang, referrer policy and identifier verdicts in older runs; cookies present before the visit until
// PI PR 4) are optional: absent = not measured, and the class they feed is not derived. First party = the site host
// without "www." and its subdomains (no public-suffix list; a site on a sibling subdomain is treated as third
// party). Erasable TS only.
import type { ConsentState, IdentifierVerdict, ObservedRequest, PageObservation } from '../tracking-check/types.ts';
import { vendorForUrl, vendorById, vendorPrivacy } from '../tracking-vendors.ts';
import type { RecipientRole } from '../tracking-vendors.ts';
import { cookieEntry } from '../cookie-registry.ts';
import { eventSensitivity, pageSensitivity } from './sensitivity-terms.ts';
import type { Art9Category, Sensitivity, SensitivityLevel } from './sensitivity-terms.ts';
import { effectiveDecisions } from './sensitive-paths.ts';
import type { SensitivePathDecision } from './sensitive-paths.ts';
import { assessRisk, PUBLIC_CLASSES } from './risk.ts';
import type { ObservationClass, RiskAssessment, RiskLevel } from './risk.ts';

export type { IdentifierVerdict };

export interface RiskState {
  state: ConsentState;
  requests: ObservedRequest[];
  cookies: { name: string; domain: string }[];
  /** Cookies present before the first page load (phase 2 probe). */
  preexistingCookies?: { name: string; domain: string }[];
  identifiers?: IdentifierVerdict[];
}
export interface RiskPage {
  path: string; title?: string | null; h1?: string | null; lang?: string | null;
  /** Referrer-Policy in force on the page (header or <meta name="referrer">); absent = browser default. */
  referrerPolicy?: string | null;
  states: RiskState[];
}
export interface RiskContext { siteHost: string; preset: Art9Category | null; decisions?: readonly SensitivePathDecision[] }
export interface RiskEvidence {
  host: string; endpoint: string | null; vendorId: string | null;
  /** Names of the vendor's page parameters the request carried. */
  pageParams: string[];
  /** The page's referrer policy sends the full page address. */
  referrer: boolean;
  /** 'param:<name>' or 'cookie:<name>'. */
  identifier: string | null;
  /** Cookie or storage key name. */
  name: string | null;
  term: string | null; category: Art9Category | null;
  /** The vendor's event name matched a strong term (the name itself is never kept). */
  eventName: boolean;
}
export interface RiskObservation {
  cls: ObservationClass; path: string; state: ConsentState; role: RecipientRole | null; hasIdentifier: boolean;
  evidence: RiskEvidence; assessment: RiskAssessment;
}
export interface PageRisk {
  path: string; sensitivity: Sensitivity; observations: RiskObservation[];
  /** Third parties on a sensitive page for which CortIQ cannot determine whether the page address is sent. */
  undetermined: { state: ConsentState; host: string; vendorId: string | null }[];
}
export interface PublicRiskObservation {
  cls: ObservationClass; path: string; state: ConsentState; level: RiskLevel; ruleId: string; version: string;
  host: string; endpoint: string | null; vendorId: string | null; identifier: string | null; name: string | null;
}

const BEFORE_CONSENT: readonly ConsentState[] = ['none', 'reject'];
const FULL_URL_POLICIES = new Set(['unsafe-url', 'no-referrer-when-downgrade']);
/** Query parameter names that carry a visitor or browser identifier in vendor requests. */
const IDENTIFIER_PARAMS = new Set(['cid', 'uid', 'user_id', 'fbp', '_fbp', 'fbc', '_fbc', 'ttp', '_ttp']);
/** Known measurement endpoints (spec §2.1): a hit here is tracking even without an identifier parameter. */
const MEASUREMENT_ENDPOINTS: Record<string, RegExp> = { ga4: /\/(g|j)\/collect$/, meta: /^\/tr\/?$/, 'tiktok-pixel': /^\/api\/v2\/pixel/ };
/** M-2: in a partial consent state, the category the visitor did not accept. */
const NOT_GRANTED: Partial<Record<ConsentState, 'analytics' | 'marketing'>> = { analytics_only: 'marketing', marketing_only: 'analytics' };
/** M-3: a GA4 hit through server-side tagging on the site's own domain (same test as the probe's ga4Hit: tid must
 * start with "G-", case-sensitive — "GT-" containers are not GA4). */
const isSstGa4Hit = (u: URL) => u.pathname === '/g/collect' && /^G-/.test(u.searchParams.get('tid') ?? '');

const bare = (host: string) => host.toLowerCase().replace(/^\./, '');
const firstParty = (host: string, base: string) => { const h = bare(host); return h === base || h.endsWith('.' + base); };

function httpUrl(raw: string): URL | null {
  try { const u = new URL(raw); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null; } catch { return null; }
}

/** A probe page → risk input. Failed and challenged states are left out; absent probe fields stay absent. */
export function riskPageFrom(page: PageObservation): RiskPage | null {
  if (!page.browser) return null;
  const m = page.browser.pageMeta;
  return {
    path: page.path,
    ...(m ? { title: m.title, h1: m.h1, lang: m.lang, referrerPolicy: m.referrerPolicy } : {}),
    states: page.browser.states.filter((s) => !s.error && !s.challenge)
      .map((s) => ({ state: s.state, requests: s.requests, cookies: s.cookies, ...(s.identifiers ? { identifiers: s.identifiers } : {}) })),
  };
}

/** I-1: a sensitive_transfer candidate for one state+host, kept so the merged observation is order-independent. */
interface SensitiveBest {
  role: RecipientRole | null; hasIdentifier: boolean; vendorId: string | null; endpoint: string | null;
  identifier: string | null; pageParams: Set<string>; referrer: boolean; level: RiskLevel;
  eventName: boolean; eventCategory: Art9Category | null;
}

export function assessPage(page: RiskPage, ctx: RiskContext): PageRisk {
  const base = bare(ctx.siteHost).replace(/^www\./, '');
  const decisions = ctx.decisions ?? [];
  const sensitivity = pageSensitivity(page, ctx.preset, decisions);
  const rejectedHere = new Set(effectiveDecisions(page.path, decisions).filter((d) => d.status === 'rejected').map((d) => d.category));
  const fullReferrer = FULL_URL_POLICIES.has((page.referrerPolicy ?? '').trim().toLowerCase());
  const observations: RiskObservation[] = [];
  const undetermined: PageRisk['undetermined'] = [];
  const seen = new Set<string>();
  // I-1: one entry per state+host, holding whichever candidate request yields the highest level, with
  // evidence (pageParams, referrer) merged across all qualifying requests to that host in that state —
  // so the result never depends on request order (uncertainty never lowers a level, spec §2.3).
  const sensitiveBest = new Map<string, SensitiveBest>();

  const add = (cls: ObservationClass, state: ConsentState, role: RecipientRole | null, hasIdentifier: boolean,
    ev: Partial<RiskEvidence> & { host: string }, level: SensitivityLevel = sensitivity.level) => {
    const evidence: RiskEvidence = { endpoint: null, vendorId: null, pageParams: [], referrer: false, identifier: null, name: null, term: null, category: null, eventName: false, ...ev };
    const key = `${cls}|${state}|${evidence.host}|${evidence.name ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    observations.push({ cls, path: page.path, state, role, hasIdentifier, evidence,
      assessment: assessRisk({ cls, sensitivity: level, role, hasIdentifier, consentState: state }) });
  };

  for (const s of page.states) {
    for (const c of s.preexistingCookies ?? []) {
      if (!firstParty(c.domain, base)) add('preexisting_cookie', s.state, null, true, { host: bare(c.domain), name: c.name });
    }
    for (const k of s.identifiers ?? []) {
      if (k.longLived && k.highEntropy && !cookieEntry(k.name)) {
        add('unknown_identifier', s.state, null, true, { host: bare(k.domain ?? ctx.siteHost), name: k.name });
      }
    }
    const vendorCookie = new Map<string, string>();
    for (const c of s.cookies) {
      const id = cookieEntry(c.name)?.vendorId;
      if (id && !vendorCookie.has(id)) vendorCookie.set(id, c.name);
    }
    for (const r of s.requests) {
      const u = httpUrl(r.url);
      if (!u) continue;
      const isFirstParty = firstParty(u.hostname, base);
      const sst = isFirstParty && isSstGa4Hit(u);
      if (isFirstParty && !sst) continue;
      const vendor = sst ? vendorById('ga4') : vendorForUrl(r.url);
      const privacy = vendor ? vendorPrivacy(vendor.id) : null;
      const role = privacy?.recipientRole?.value ?? null;
      const names = [...new Set(u.searchParams.keys())];
      const idParam = names.find((n) => IDENTIFIER_PARAMS.has(n));
      const idCookie = vendor ? vendorCookie.get(vendor.id) : undefined;
      const identifier = idParam ? `param:${idParam}` : idCookie ? `cookie:${idCookie}` : null;
      const hasIdentifier = identifier !== null;
      const ev = { host: u.hostname, endpoint: u.pathname, vendorId: vendor?.id ?? null, identifier };

      const notGranted = NOT_GRANTED[s.state];
      const withoutConsent = BEFORE_CONSENT.includes(s.state) || (!!notGranted && vendor?.category === notGranted);
      if (withoutConsent && vendor?.kind !== 'cmp') {
        const measured = !!vendor && (vendor.category === 'analytics' || vendor.category === 'marketing')
          && (hasIdentifier || !!MEASUREMENT_ENDPOINTS[vendor.id]?.test(u.pathname));
        add(measured ? 'tracking_before_consent' : 'request_before_consent', s.state, role, hasIdentifier, ev);
      }
      const rawEvent = eventSensitivity(vendor?.id ?? null, u.searchParams);
      const evHit = rawEvent && !rejectedHere.has(rawEvent.category) ? rawEvent : null;
      const pageSensitive = sensitivity.level !== 'none';
      if (pageSensitive || evHit) {
        const known = privacy?.pageParams?.names ?? null;
        const leaked = pageSensitive && known ? names.filter((n) => known.includes(n)) : [];
        const pageLeak = pageSensitive && (leaked.length > 0 || fullReferrer);
        if (pageLeak || evHit) {
          const levelIn = pageSensitive ? sensitivity.level : 'suggested';
          const level = assessRisk({ cls: 'sensitive_transfer', sensitivity: levelIn, role, hasIdentifier, consentState: s.state }).level;
          const key = `${s.state}|${u.hostname}`;
          const existing = sensitiveBest.get(key);
          if (!existing) {
            sensitiveBest.set(key, { role, hasIdentifier, vendorId: vendor?.id ?? null, endpoint: u.pathname, identifier,
              pageParams: new Set(leaked), referrer: pageSensitive && fullReferrer, level,
              eventName: !!evHit, eventCategory: evHit?.category ?? null });
          } else {
            leaked.forEach((p) => existing.pageParams.add(p));
            existing.referrer = existing.referrer || (pageSensitive && fullReferrer);
            if (evHit && !existing.eventName) { existing.eventName = true; existing.eventCategory = evHit.category; }
            if (level > existing.level) {
              existing.role = role; existing.hasIdentifier = hasIdentifier; existing.vendorId = vendor?.id ?? null;
              existing.endpoint = u.pathname; existing.identifier = identifier; existing.level = level;
            }
          }
        } else if (pageSensitive && !known && !undetermined.some((x) => x.state === s.state && x.host === u.hostname)) {
          undetermined.push({ state: s.state, host: u.hostname, vendorId: vendor?.id ?? null });
        }
      }
    }
  }
  // Flush the merged sensitive_transfer candidates (I-1): one per state+host, at its highest level.
  for (const [key, best] of sensitiveBest) {
    const [state, host] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)] as [ConsentState, string];
    const pageSensitive = sensitivity.level !== 'none';
    add('sensitive_transfer', state, best.role, best.hasIdentifier,
      { host, endpoint: best.endpoint, vendorId: best.vendorId, identifier: best.identifier, pageParams: [...best.pageParams],
        referrer: best.referrer, eventName: best.eventName,
        term: pageSensitive ? sensitivity.term : null,
        category: pageSensitive ? sensitivity.category : best.eventCategory },
      pageSensitive ? sensitivity.level : 'suggested');
  }
  // M-1: a host already covered by a sensitive_transfer in a state is not also listed as undetermined there.
  const finalUndetermined = undetermined.filter((u) => !sensitiveBest.has(`${u.state}|${u.host}`));
  // A host that was tracked in a state is not also listed as a plain request in that state.
  const tracked = new Set(observations.filter((o) => o.cls === 'tracking_before_consent').map((o) => `${o.state}|${o.evidence.host}`));
  const kept = observations.filter((o) => o.cls !== 'request_before_consent' || !tracked.has(`${o.state}|${o.evidence.host}`));
  return { path: page.path, sensitivity, observations: kept, undetermined: finalUndetermined };
}

export function maxLevel(obs: RiskObservation[]): RiskLevel | null {
  return obs.reduce<RiskLevel | null>((m, o) => (m === null || o.assessment.level > m ? o.assessment.level : m), null);
}

/** Spec §5: what the public Tracking Check may show — levels 1–4, no sensitivity, term, category or undetermined.
 * I-2 defence in depth: `name` and `endpoint` are already sanitised/capped upstream (makeSanitiser's
 * sanitiseIdentifierName and sanitiseUrl), but this is the last stop before the public report, so they are capped
 * again here. */
export function publicView(r: PageRisk): PublicRiskObservation[] {
  return r.observations.filter((o) => PUBLIC_CLASSES.includes(o.cls)).map((o) => ({
    cls: o.cls, path: o.path, state: o.state, level: o.assessment.level, ruleId: o.assessment.ruleId, version: o.assessment.version,
    host: o.evidence.host, endpoint: o.evidence.endpoint ? o.evidence.endpoint.slice(0, 200) : o.evidence.endpoint,
    vendorId: o.evidence.vendorId, identifier: o.evidence.identifier,
    name: o.evidence.name ? o.evidence.name.slice(0, 100) : o.evidence.name,
  }));
}
