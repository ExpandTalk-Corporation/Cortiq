// supabase/functions/_shared/privacy-intel/sensitivity-terms.ts
// Spec 2026-12-12 §3: the art. 9 categories and the literal sv + en terms that suggest a page concerns one of them.
// Matching is literal on normalised text with whole-word boundaries (same approach as policy-terms.ts); no AI
// interpretation. A strong hit is a suggestion the customer confirms or rejects; a weak hit only, or a page in another
// language, is "check manually". Party and religious community names are deliberately absent: the industry preset
// covers those sites. The list is a draft until the jurist-agent review (spec §8). Erasable TS only.
import { normalise, wordRe } from './policy-terms.ts';
import { effectiveDecisions } from './sensitive-paths.ts';
import type { SensitivePathDecision } from './sensitive-paths.ts';

export const SENSITIVITY_TERMS_VERSION = '2026.12.12-1';
export const ART9_CATEGORIES = [
  'racial_ethnic_origin', 'political_opinions', 'religious_beliefs', 'trade_union',
  'genetic_data', 'biometric_data', 'health', 'sex_life_orientation',
] as const;
export type Art9Category = typeof ART9_CATEGORIES[number];
export interface SensitivityTerm { category: Art9Category; en: readonly string[]; sv: readonly string[]; weak?: readonly string[] }

export const SENSITIVITY_TERMS: readonly SensitivityTerm[] = [
  { category: 'health',
    en: ['ivf', 'fertility', 'fertility treatment', 'hiv', 'abortion', 'psychiatry', 'addiction', 'oncology', 'eating disorder', 'health', 'clinic'],
    sv: ['fertilitet', 'fertilitetsbehandling', 'provrörsbefruktning', 'abort', 'psykiatri', 'psykiatrisk', 'missbruk', 'beroendevård', 'onkologi', 'ätstörning', 'hälsa', 'klinik'],
    weak: ['health', 'clinic', 'hälsa', 'klinik'] },
  { category: 'sex_life_orientation',
    en: ['lgbt', 'lgbtq', 'transgender', 'gender affirming', 'dating'],
    sv: ['hbtq', 'hbtqi', 'transperson', 'könsbekräftande', 'dejting'],
    weak: ['dating', 'dejting'] },
  { category: 'political_opinions',
    en: ['party manifesto', 'party membership', 'politics'],
    sv: ['partiprogram', 'valmanifest', 'partimedlem', 'politik'],
    weak: ['politics', 'politik'] },
  { category: 'religious_beliefs',
    en: ['parish', 'mosque', 'synagogue', 'church'],
    sv: ['församling', 'moské', 'synagoga', 'gudstjänst', 'kyrka'],
    weak: ['church', 'kyrka'] },
  { category: 'trade_union',
    en: ['trade union', 'labour union', 'labor union'],
    sv: ['fackförbund', 'fackförening'] },
  { category: 'racial_ethnic_origin',
    en: ['ethnic origin', 'racial origin'],
    sv: ['etnisk tillhörighet', 'etniskt ursprung'] },
  { category: 'genetic_data',
    en: ['dna test', 'genetic testing'],
    sv: ['gentest', 'genetisk testning'] },
  { category: 'biometric_data',
    en: ['biometric data', 'facial recognition'],
    sv: ['biometrisk', 'biometriska uppgifter', 'ansiktsigenkänning'] },
];

export type SensitivityLevel = 'none' | 'suggested' | 'confirmed';
export type MatchedIn = 'path' | 'title' | 'h1' | 'event';
export interface SensitivityHit { category: Art9Category; term: string; where: MatchedIn; weak: boolean }
/** The site's own page text. title/h1/lang are recorded by the probe from phase 2; absent = not measured. */
export interface PageText { path: string; title?: string | null; h1?: string | null; lang?: string | null }
export interface Sensitivity {
  level: SensitivityLevel; category: Art9Category | null; source: 'preset' | 'term' | 'customer' | null;
  term: string | null; where: MatchedIn | null;
  /** Weak hits only, or a page language outside sv/en: a person should look. */
  checkManually: boolean;
  hits: SensitivityHit[];
}

const SUPPORTED_LANG = /^(sv|en)(-|$)/i;

/** Path segments decoded (malformed encoding kept as is) and joined with spaces; _ + . separate words. */
function pathText(path: string): string {
  return path.split('/').map((seg) => { try { return decodeURIComponent(seg); } catch { return seg; } })
    .join(' ').replace(/[_+.]/g, ' ');
}

export function findSensitiveTerms(text: string, where: MatchedIn): SensitivityHit[] {
  const t = normalise(text);
  const hits: SensitivityHit[] = [];
  for (const entry of SENSITIVITY_TERMS) {
    for (const term of new Set([...entry.en, ...entry.sv])) {
      if (wordRe(term).test(t)) hits.push({ category: entry.category, term, where, weak: !!entry.weak?.includes(term) });
    }
  }
  return hits;
}

/** Spec §3: preset → confirmed for every page; else a confirmed customer decision on the path → confirmed; else the
 * first strong hit whose category the customer has not rejected for this path → suggested. */
export function pageSensitivity(page: PageText, preset: Art9Category | null,
  decisions: readonly SensitivePathDecision[] = []): Sensitivity {
  const hits = [
    ...findSensitiveTerms(pathText(page.path), 'path'),
    ...(page.title ? findSensitiveTerms(page.title, 'title') : []),
    ...(page.h1 ? findSensitiveTerms(page.h1, 'h1') : []),
  ];
  if (preset) return { level: 'confirmed', category: preset, source: 'preset', term: null, where: null, checkManually: false, hits };
  const own = effectiveDecisions(page.path, decisions);
  const confirmed = own.find((d) => d.status === 'confirmed');
  if (confirmed) {
    return { level: 'confirmed', category: confirmed.category, source: 'customer', term: null, where: null, checkManually: false, hits };
  }
  const rejected = new Set(own.filter((d) => d.status === 'rejected').map((d) => d.category));
  const otherLang = !!page.lang && !SUPPORTED_LANG.test(page.lang);
  const strong = otherLang ? undefined : hits.find((h) => !h.weak && !rejected.has(h.category));
  if (strong) {
    return { level: 'suggested', category: strong.category, source: 'term', term: strong.term, where: strong.where, checkManually: false, hits };
  }
  return { level: 'none', category: null, source: null, term: null, where: null, checkManually: otherLang || hits.length > 0, hits };
}

/** Spec §4.2: the event-name parameter per vendor. Only parameters the sanitiser keeps (url-sanitise.js KEEP) can be
 * read; Meta's `ev` is masked there, so it is not listed (phase 3 ruling). */
export const EVENT_NAME_PARAM: Readonly<Record<string, string>> = { ga4: 'en' };

/** The first strong term in the vendor's event name, or null. The caller stores only the category — never the name. */
export function eventSensitivity(vendorId: string | null, params: URLSearchParams): SensitivityHit | null {
  const param = vendorId ? EVENT_NAME_PARAM[vendorId] : undefined;
  const value = param ? params.get(param) : null;
  if (!value || value.startsWith('~')) return null;
  return findSensitiveTerms(value.replace(/[_-]+/g, ' '), 'event').find((h) => !h.weak) ?? null;
}
