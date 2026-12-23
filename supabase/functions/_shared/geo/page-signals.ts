// Page signals for the AI Visibility audit (spec 2026-12-23-ai-visibility-schema-crawl-delta-design.md): schema depth
// (sameAs, article author, FAQ/HowTo, prices without Offer markup) and robots directives (meta + X-Robots-Tag). Read
// only from the fetched HTML and headers. Recommendations only: no score weight, so SCORE_VERSION is unchanged.
// One path for both modes: page mode passes the one audited page, site mode every sampled page.

import { jsonLdNodes, nodeTypes, type JsonLdNode } from './json-ld.ts';
import { htmlToText } from './site-checks.ts';

export type PageSignalKey =
  | 'schema_same_as' | 'schema_author_missing' | 'schema_author_org' | 'schema_rich_result_limited' | 'schema_offer_missing'
  | 'robots_noindex' | 'robots_nosnippet' | 'robots_noai';

const LOCAL_BUSINESS_TYPES = ['LocalBusiness', 'Restaurant', 'Store', 'Hotel', 'MedicalBusiness', 'AutomotiveBusiness', 'ProfessionalService', 'LegalService', 'FinancialService'];
export const ORG_TYPES = [
  'Organization', 'Corporation', 'NGO', 'EducationalOrganization', 'GovernmentOrganization', 'NewsMediaOrganization',
  'OnlineBusiness', 'OnlineStore', 'MedicalOrganization', 'SportsOrganization', ...LOCAL_BUSINESS_TYPES,
];
export const ARTICLE_TYPES = ['Article', 'NewsArticle', 'BlogPosting', 'TechArticle', 'ScholarlyArticle', 'Report'];
const LIMITED_RICH_TYPES = ['FAQPage', 'HowTo'];
const OFFER_TYPES = ['Product', 'Offer', 'AggregateOffer', 'SoftwareApplication', 'Service', 'ProductGroup'];

const isOrg = (n: JsonLdNode) => nodeTypes(n).some((t) => ORG_TYPES.includes(t));
const filled = (v: unknown) => (Array.isArray(v) ? v.some(filled) : typeof v === 'string' ? v.trim().length > 0 : !!v);

export type AuthorKind = 'missing' | 'person' | 'organization' | 'unknown';

/** What an article node's author is. A reference that does not resolve on the page is `unknown`, never `missing`. */
export function authorKind(article: JsonLdNode, nodes: JsonLdNode[]): AuthorKind {
  const raw = article.author;
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return 'missing';
  const byId = new Map(nodes.filter((n) => typeof n['@id'] === 'string').map((n) => [n['@id'] as string, n]));
  const kinds = (Array.isArray(raw) ? raw : [raw]).map((a): AuthorKind => {
    if (typeof a === 'string') return a.trim() ? 'unknown' : 'missing';
    if (typeof a !== 'object' || a === null) return 'unknown';
    let node = a as JsonLdNode;
    if (!nodeTypes(node).length && typeof node['@id'] === 'string') node = byId.get(node['@id']) ?? node;
    const types = nodeTypes(node);
    if (types.includes('Person')) return 'person';
    if (types.some((t) => ORG_TYPES.includes(t))) return 'organization';
    return 'unknown';
  });
  if (kinds.includes('person')) return 'person';
  if (kinds.includes('unknown')) return 'unknown';
  return kinds.every((k) => k === 'organization') ? 'organization' : 'missing';
}

// A currency symbol or code next to a number: "$29", "€ 9,90", "299 kr", "1 200 SEK", "49 EUR/month".
const PRICE = /(?:[$€£]\s?\d[\d\s.,]*\d?|\b\d[\d\s.,]*\s?(?:kronor|kr|sek|eur|usd|gbp|nok|dkk|€)(?![a-zå-ö]))/gi;

/** Price mentions in the page's visible text (head, scripts and styles left out). */
export function priceMentions(html: string): number {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
    .replace(/<(script|style|template|svg|noscript)\b[\s\S]*?<\/\1>/gi, ' ');
  return (htmlToText(body).match(PRICE) ?? []).length;
}

export function schemaSignals(html: string): PageSignalKey[] {
  const nodes = jsonLdNodes(html);
  const types = new Set(nodes.flatMap(nodeTypes));
  const out: PageSignalKey[] = [];
  const orgs = nodes.filter(isOrg);
  if (orgs.some((o) => filled(o.name)) && !orgs.some((o) => filled(o.sameAs))) out.push('schema_same_as');
  const authors = nodes.filter((n) => nodeTypes(n).some((t) => ARTICLE_TYPES.includes(t))).map((a) => authorKind(a, nodes));
  if (authors.includes('missing')) out.push('schema_author_missing');
  else if (authors.length && authors.every((k) => k === 'organization')) out.push('schema_author_org');
  if (LIMITED_RICH_TYPES.some((t) => types.has(t))) out.push('schema_rich_result_limited');
  if (![...types].some((t) => OFFER_TYPES.includes(t)) && priceMentions(html) >= 2) out.push('schema_offer_missing');
  return out;
}

// ── Robots directives ────────────────────────────────────────────────────────────────────────────

export interface RobotsDirective { directive: string; scope: string }

// "max-snippet:0" is a directive with a value, not a user-agent prefix.
const VALUE_DIRECTIVES = new Set(['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after']);

/** Directives from one X-Robots-Tag value; "googlebot: noindex, nofollow" scopes both to googlebot. */
export function parseXRobotsTag(value: string | null | undefined): RobotsDirective[] {
  if (!value) return [];
  const out: RobotsDirective[] = [];
  let scope = 'all';
  for (const raw of value.split(',')) {
    let token = raw.trim().toLowerCase();
    if (!token) continue;
    const m = token.match(/^([a-z0-9_-]+)\s*:\s*(.*)$/);
    if (m && !VALUE_DIRECTIVES.has(m[1])) { scope = m[1]; token = m[2].trim(); }
    if (token) out.push({ directive: token.replace(/\s+/g, ''), scope });
  }
  return out;
}

/** Directives from `<meta name="robots">` (scope all) and any other named meta, e.g. googlebot. */
export function metaRobotsDirectives(html: string): RobotsDirective[] {
  const out: RobotsDirective[] = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const name = tag.match(/\bname\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1] ?? tag.match(/\bcontent\s*=\s*([^\s>]+)/i)?.[1];
    if (!name || content == null) continue;
    if (name !== 'robots' && !/bot$/.test(name)) continue;
    const scope = name === 'robots' ? 'all' : name;
    for (const d of content.split(',')) {
      const directive = d.trim().toLowerCase().replace(/\s+/g, '');
      if (directive) out.push({ directive, scope });
    }
  }
  return out;
}

const GOOGLE_SCOPES = new Set(['all', 'googlebot']);

export function robotsSignals(directives: RobotsDirective[]): PageSignalKey[] {
  const forGoogle = directives.filter((d) => GOOGLE_SCOPES.has(d.scope)).map((d) => d.directive);
  const out: PageSignalKey[] = [];
  if (forGoogle.some((d) => d === 'noindex' || d === 'none')) out.push('robots_noindex');
  if (forGoogle.some((d) => d === 'nosnippet' || d === 'max-snippet:0')) out.push('robots_nosnippet');
  if (directives.some((d) => d.directive === 'noai' || d.directive === 'noimageai')) out.push('robots_noai');
  return out;
}

/** Every page signal for one page: its raw HTML and its X-Robots-Tag header (null when absent). */
export function pageSignals(html: string, xRobotsTag: string | null | undefined): PageSignalKey[] {
  return [...robotsSignals([...metaRobotsDirectives(html), ...parseXRobotsTag(xRobotsTag)]), ...schemaSignals(html)];
}

// ── Recommendations ──────────────────────────────────────────────────────────────────────────────

export interface PageSignalRecommendation {
  key: PageSignalKey;
  priority: 'high' | 'medium' | 'low';
  category: string;
  issue: string;
  fix: string;
  urls?: string[];
}

const COPY: Record<PageSignalKey, { priority: 'high' | 'medium' | 'low'; category: string; issue: string; fix: string }> = {
  robots_noindex: {
    priority: 'high', category: 'AI access', issue: 'noindex in the robots meta tag or X-Robots-Tag header',
    fix: 'Google\'s AI features (AI Overviews, AI Mode) use the Search index, so a noindex page is not shown there or in Search. If the page should be found, remove noindex from the meta tag and the X-Robots-Tag header. If it is meant to stay out, leave it.',
  },
  robots_nosnippet: {
    priority: 'medium', category: 'AI access', issue: 'nosnippet or max-snippet:0 in the robots meta tag or X-Robots-Tag header',
    fix: 'Google applies snippet controls to its AI features too: with nosnippet the page\'s text is not used as a direct source in AI Overviews or AI Mode. If that is not intended, remove it; to keep only one part out, use data-nosnippet on that element instead.',
  },
  robots_noai: {
    priority: 'low', category: 'AI access', issue: 'noai or noimageai in the robots meta tag or X-Robots-Tag header',
    fix: 'noai and noimageai are not part of the robots standard, and the large AI crawlers do not document that they honour them. To keep training crawlers out, add robots.txt groups for them; the AI search and agent crawlers can stay allowed. If the tag is there by mistake, remove it.',
  },
  schema_same_as: {
    priority: 'low', category: 'Schema', issue: 'Organization markup has no sameAs links',
    fix: 'Add sameAs to the Organization node with the URLs of profiles that are about the organisation: its company registry entry, LinkedIn company page, Wikidata or Wikipedia entry, and official social accounts. They tie the name on the site to the same entity elsewhere. Use only profiles that exist.',
  },
  schema_author_missing: {
    priority: 'medium', category: 'Schema', issue: 'Article markup without an author',
    fix: 'Add author to the Article (or BlogPosting/NewsArticle) node: a Person with name and url (an author page on the site) when a person wrote it, an Organization when the organisation did. Use the byline the page already shows.',
  },
  schema_author_org: {
    priority: 'low', category: 'Schema', issue: 'Article author is the organisation, not a person',
    fix: 'If a named person wrote the article, set author to a Person with name and url (an author page on the site) and keep the organisation as publisher. If the organisation really is the author, leave it.',
  },
  schema_rich_result_limited: {
    priority: 'low', category: 'Schema', issue: 'FAQPage or HowTo markup: Google limits these rich results',
    fix: 'Google shows FAQ rich results only for well-known government and health sites (since August 2023) and no longer shows HowTo rich results (since September 2023). The markup is still valid schema.org and other systems may read it. No change needed if the page really is a FAQ or a step-by-step guide; do not add it for the rich result alone.',
  },
  schema_offer_missing: {
    priority: 'low', category: 'Schema', issue: 'Prices on the page but no Product, Service or Offer markup',
    fix: 'If the page sells or prices something, describe it: Product or Service (SoftwareApplication for software) with an offers node (price, priceCurrency, and for subscriptions a UnitPriceSpecification with the billing period). Use the prices shown on the page. If the prices are only mentioned in passing, leave it.',
  },
};

const ORDER: PageSignalKey[] = [
  'robots_noindex', 'robots_nosnippet', 'robots_noai',
  'schema_author_missing', 'schema_author_org', 'schema_same_as', 'schema_offer_missing', 'schema_rich_result_limited',
];

/**
 * One recommendation per key. Page mode (one page): the plain issue. Site mode: "N of M sampled pages" and the URLs.
 * Pages without a fetched body (errors, time budget) are not in `pages`.
 */
export function pageSignalRecommendations(pages: Array<{ url: string; signals: PageSignalKey[] }>, siteMode: boolean): PageSignalRecommendation[] {
  const out: PageSignalRecommendation[] = [];
  for (const key of ORDER) {
    const urls = pages.filter((p) => p.signals.includes(key)).map((p) => p.url);
    if (!urls.length) continue;
    const c = COPY[key];
    out.push(siteMode
      ? { key, priority: c.priority, category: c.category, urls, issue: `${c.issue} (${urls.length} of ${pages.length} sampled ${pages.length === 1 ? 'page' : 'pages'})`, fix: c.fix }
      : { key, ...c });
  }
  return out;
}
