// Site mode for the AI Visibility audit (geo-analyze): picks a sample of pages by section from the sitemap (or
// the home page's links), runs the page checks on each, compares pages within a section (template text, stub
// pages) and follows redirects for a few fixed paths. Site files (robots.txt, llms.txt, the ARD manifest), the UA
// probe and the AI note stay site-level and run once in geo-analyze. Pure apart from the injected `get`.
// Copy says "sampled" and "estimate": the audit never claims every page was checked.

import { parseSitemap, parseRobotsSitemaps, parseLinks } from '../tracking-check/pages.ts';
import { checkRendering, checkHeadingOrder, checkControlNames, countRawWords, countWords, htmlToText } from './site-checks.ts';
import { extractSchemaTypes } from './json-ld.ts';
import { analyzeCitability } from './citability.ts';
import { pageSignals, pageSignalRecommendations, type PageSignalKey } from './page-signals.ts';
import { hostForwardingStep, plural, redirectEvidence, REDIRECT_HOSTING_NOTE, type AuditScope, type RedirectMadeBy, type SampleSource } from './site-report.ts';

export { htaccessRedirectRule, REDIRECT_HOSTING_NOTE, siteScopeLine } from './site-report.ts';
export { hostForwarding, hostForwardingStep, redirectEvidence } from './site-report.ts';
export type { AuditScope, NotAuditedReason, RedirectMadeBy, RedirectOrigin, SampleSource } from './site-report.ts';

export const MAX_PAGES = 15;               // home included
export const PER_SECTION = 2;
/** A section with at least this many URLs is a template: two deep pages are sampled so they can be compared. */
export const TEMPLATE_SECTION_URLS = 10;
export const THIN_WORDS = 300;             // the thin_content threshold in geo-analyze
export const TEMPLATE_SIMILARITY = 0.8;
export const STUB_MAX_WORDS = 60;
export const MAX_CHILD_SITEMAPS = 5;
export const MAX_SITEMAP_URLS = 5000;
export const PAGE_CONCURRENCY = 2;
export const PAGE_GAP_MS = 400;
export const REDIRECT_PATHS = ['/', '/llms.txt', '/robots.txt', '/sitemap.xml'] as const;
const SITEMAP_CANDIDATES = ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml'];
const SHINGLE_SIZE = 4;
const MIN_SHINGLES = 20;

export interface Fetched {
  status: number;
  body: string;
  finalUrl?: string;
  hops?: Hop[];
  headers?: Headers;
}
export interface Hop {
  url: string;
  status: number;
  /** Redirect checks only: response header names (lowercase). */
  headerNames?: string[];
  server?: string;
}
export type Getter = (url: string, opts: { maxBytes: number; timeoutMs: number; hopHeaders?: boolean }) => Promise<Fetched>;

const PAGE_FETCH = { maxBytes: 1_500_000, timeoutMs: 8000 };
const SITEMAP_FETCH = { maxBytes: 3_000_000, timeoutMs: 6000 };
const REDIRECT_FETCH = { maxBytes: 16_000, timeoutMs: 5000, hopHeaders: true };

const ok = (r: { status: number }) => r.status >= 200 && r.status < 300;
const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

export function sameSite(url: string, base: string): boolean {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && bareHost(u.hostname) === bareHost(new URL(base).hostname);
  } catch { return false; }
}

// ── Sections ──────────────────────────────────────────────────────────────────────────────────────

// A 2-letter first segment (optionally with a region, "en-gb") is a language prefix when more path follows.
const LANG_PREFIX = /^[a-z]{2}(?:-[a-z]{2})?$/i;

function segments(url: string): string[] {
  const segs = new URL(url).pathname.split('/').filter(Boolean);
  if (segs.length && LANG_PREFIX.test(segs[0])) segs.shift();
  return segs;
}

/** "/blog/" for /blog/post and /sv/blog/inlagg; "/" for the home page and language home pages. */
export function sectionOf(url: string): string {
  const segs = segments(url);
  return segs.length ? `/${segs[0].toLowerCase()}/` : '/';
}

// A language home page (/sv/) counts as a hub too: it is not an article of the "/" section.
const isHub = (url: string) => segments(url).length <= 1;

// Contact, about, legal and accessibility pages: short by nature, so a low word count is at most a note.
const UTILITY_SEGMENTS = new Set([
  'contact', 'contact-us', 'kontakt', 'kontakta-oss', 'about', 'about-us', 'om', 'om-oss',
  'privacy', 'privacy-policy', 'integritet', 'integritetspolicy', 'personuppgifter', 'personuppgiftspolicy',
  'cookies', 'cookie-policy', 'cookiepolicy', 'terms', 'terms-of-service', 'terms-and-conditions', 'villkor',
  'anvandarvillkor', 'legal', 'imprint', 'impressum', 'gdpr', 'accessibility', 'tillganglighet',
  'tillganglighetsredogorelse',
]);

/** A contact, about, privacy, cookie, terms, legal or accessibility page (any path segment, exact match). */
export function isUtilityPage(url: string): boolean {
  try { return segments(url).some((s) => UTILITY_SEGMENTS.has(s.toLowerCase())); } catch { return false; }
}

export type PageRole = 'home' | 'hub' | 'deep';
export interface SamplePick { url: string; section: string; role: PageRole }
/** deepCount: the section's URLs below the hub level, the base for the thin-page estimate. */
export interface SectionCount { section: string; urlCount: number; deepCount: number }

/**
 * Home plus up to PER_SECTION pages per section, largest sections first, MAX_PAGES in total. The first round
 * takes a deep page from every section that has one (articles, not only the hub, even when many 1-URL sections
 * fill the cap); a small section then gives its hub (/section/), a template section (TEMPLATE_SECTION_URLS or
 * more) a second deep page so pages built from the same template can be compared. URLs are moved to the home
 * page's host.
 */
export function samplePages(homeUrl: string, urls: string[], max = MAX_PAGES): { picks: SamplePick[]; sections: SectionCount[] } {
  const home = new URL(homeUrl);
  const homeKey = `${home.origin}/`;
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const raw of [homeKey, ...urls]) {
    if (!sameSite(raw, homeKey)) continue;
    const url = `${home.origin}${new URL(raw).pathname}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const s = sectionOf(url);
    const list = groups.get(s);
    if (list) list.push(url); else groups.set(s, [url]);
  }
  const sections = [...groups].map(([section, list]) => {
    const rest = list.filter((u) => u !== homeKey);
    return { section, urlCount: rest.length, deepCount: rest.filter((u) => !isHub(u)).length };
  })
    .filter((s) => s.urlCount > 0)
    .sort((a, b) => b.urlCount - a.urlCount || a.section.localeCompare(b.section));

  const picks: SamplePick[] = [{ url: homeKey, section: '/', role: 'home' }];
  const queues = sections.map(({ section, urlCount }) => {
    const list = groups.get(section)!.filter((u) => u !== homeKey);
    const hubs = list.filter(isHub);
    const deep = list.filter((u) => !isHub(u));
    // Two deep pages from different parts of the list (sitemaps are often in date order).
    const spread = deep.length > 1 ? [deep[0], deep[Math.floor(deep.length / 2)]] : deep;
    const order = urlCount >= TEMPLATE_SECTION_URLS && spread.length >= 2
      ? spread
      : [...spread.slice(0, 1), ...hubs.slice(0, 1), ...spread.slice(1), ...hubs.slice(1)];
    return { section, order: [...new Set(order)].slice(0, PER_SECTION) };
  });
  for (let round = 0; round < PER_SECTION && picks.length < max; round++) {
    for (const q of queues) {
      if (picks.length >= max) break;
      const url = q.order[round];
      if (url) picks.push({ url, section: q.section, role: isHub(url) ? 'hub' : 'deep' });
    }
  }
  return { picks, sections };
}

// ── Discovery ─────────────────────────────────────────────────────────────────────────────────────

export interface SiteUrls {
  urls: string[];
  source: SampleSource;
  /** The sitemap or page the URLs were read from. */
  from: string | null;
  /** True when a sitemap index listed more child sitemaps than were read (counts are then a lower bound). */
  partial: boolean;
  /** `lastmod` values of the page URLs in the sitemap files read (empty when no sitemap was used). */
  lastmods?: string[];
  /** True when robots.txt has a same-site Sitemap: line. */
  robotsListsSitemap?: boolean;
}

/** `lastmod` of each <url> entry in a urlset that has one. */
export function sitemapLastmods(xml: string): string[] {
  if (!/<urlset\b/i.test(xml)) return [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const lm = m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1];
    if (lm) out.push(lm);
  }
  return out;
}

/** URLs from the XML sitemap (robots.txt Sitemap lines first, then the usual paths), else the home page's links. */
export async function discoverSiteUrls(origin: string, robotsTxt: string, homeHtml: string, get: Getter): Promise<SiteUrls> {
  const listed = parseRobotsSitemaps(robotsTxt).filter((u) => sameSite(u, origin));
  const candidates = [...new Set([...listed, ...SITEMAP_CANDIDATES.map((p) => `${origin}${p}`)])];
  const read = async (url: string) => {
    try {
      const r = await get(url, SITEMAP_FETCH);
      return ok(r) && /<(urlset|sitemapindex)\b/i.test(r.body) ? { ...parseSitemap(r.body), lastmods: sitemapLastmods(r.body) } : null;
    } catch { return null; }
  };
  for (const sm of candidates) {
    const parsed = await read(sm);
    if (!parsed) continue;
    const children = parsed.sitemaps.filter((u) => sameSite(u, origin));
    const urls = [...parsed.pages];
    const lastmods = [...parsed.lastmods];
    const chosen = children.slice(0, MAX_CHILD_SITEMAPS);
    for (let i = 0; i < chosen.length; i += 2) {
      for (const child of await Promise.all(chosen.slice(i, i + 2).map(read))) if (child) { urls.push(...child.pages); lastmods.push(...child.lastmods); }
    }
    const same = [...new Set(urls.filter((u) => sameSite(u, origin)))];
    if (same.length) {
      return {
        urls: same.slice(0, MAX_SITEMAP_URLS), source: 'sitemap', from: sm, partial: children.length > chosen.length || same.length > MAX_SITEMAP_URLS,
        lastmods, robotsListsSitemap: listed.length > 0,
      };
    }
  }
  const links = parseLinks(homeHtml, `${origin}/`);
  return links.length
    ? { urls: links, source: 'links', from: `${origin}/`, partial: false, robotsListsSitemap: listed.length > 0 }
    : { urls: [], source: 'none', from: null, partial: false, robotsListsSitemap: listed.length > 0 };
}

// ── Pacing ────────────────────────────────────────────────────────────────────────────────────────

export interface PacedResult<T, R> { item: T; result?: R; error?: string; skipped?: boolean }

/**
 * Runs `fn` over `items` with at most `concurrency` in flight and `gapMs` between starts. Items not started by
 * `deadline` come back as `skipped` (the caller reports them as not audited) instead of the request timing out.
 */
export async function runPaced<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  opts: { deadline: number; concurrency?: number; gapMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<PacedResult<T, R>[]> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = opts.gapMs ?? PAGE_GAP_MS;
  const out: PacedResult<T, R>[] = items.map((item) => ({ item, skipped: true }));
  let next = 0;
  let lastStart = -Infinity;
  let gate: Promise<void> = Promise.resolve();
  const slot = () => (gate = gate.then(async () => {
    const wait = lastStart + gap - now();
    if (wait > 0) await sleep(wait);
    lastStart = now();
  }));
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await slot();
      if (now() >= opts.deadline) { next = items.length; return; }
      try { out[i] = { item: items[i], result: await fn(items[i]) }; }
      catch (e) { out[i] = { item: items[i], error: errText(e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? PAGE_CONCURRENCY, items.length) }, worker));
  return out;
}

// ── Page checks ───────────────────────────────────────────────────────────────────────────────────

const stripChrome = (html: string) => html
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
  .replace(/<(script|style|template|svg|nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');

/** A prerender that fell back to a stub: one heading and a short description, nothing else. */
export function isStubPage(html: string): boolean {
  if (!/<h1\b/i.test(html)) return false;
  const main = stripChrome(html);
  if (/<h[2-6]\b/i.test(main)) return false;
  if ((main.match(/<p\b/gi) ?? []).length > 1) return false;
  return countWords(htmlToText(main)) <= STUB_MAX_WORDS;
}

export interface PageResult {
  url: string;
  section: string;
  role: PageRole;
  status: number | null;
  finalUrl?: string;
  error?: string;
  words?: number;
  noscriptWords?: number;
  rendering?: 'server-rendered' | 'partly' | 'javascript-only';
  h1Count?: number;
  h2Count?: number;
  headingSkips?: number;
  schemaTypes?: string[];
  citability?: number | null;
  passages?: number;
  unnamedButtons?: number;
  unnamedLinks?: number;
  thin?: boolean;
  stub?: boolean;
  /** Schema depth and robots directive findings (page-signals.ts). */
  signals?: PageSignalKey[];
}

/** The page-level checks on one sampled page's raw HTML (the same functions as the single-URL audit). */
export function analyzePage(pick: SamplePick, html: string, status: number, finalUrl?: string, xRobotsTag?: string | null): PageResult {
  const { words, noscriptWords } = countRawWords(html);
  const cit = analyzeCitability(html);
  const controls = checkControlNames(html);
  return {
    url: pick.url, section: pick.section, role: pick.role, status, ...(finalUrl && finalUrl !== pick.url ? { finalUrl } : {}),
    words, noscriptWords,
    rendering: checkRendering(html).verdict,
    h1Count: (html.match(/<h1\b/gi) ?? []).length,
    h2Count: (html.match(/<h2\b/gi) ?? []).length,
    headingSkips: checkHeadingOrder(html).length,
    schemaTypes: extractSchemaTypes(html),
    citability: cit.reliable ? cit.score : null,
    passages: cit.passages,
    unnamedButtons: controls.buttons,
    unnamedLinks: controls.links,
    thin: words < THIN_WORDS,
    stub: isStubPage(html),
    signals: pageSignals(html, xRobotsTag),
  };
}

// ── Template text ─────────────────────────────────────────────────────────────────────────────────

export function shingles(html: string, k = SHINGLE_SIZE): Set<string> {
  const words = htmlToText(stripChrome(html)).toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(' '));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const s of a) if (b.has(s)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface TemplateScore { section: string; similarity: number; urls: string[] }

/**
 * Highest pairwise text similarity per section. Text shared with pages of another section (navigation, footer,
 * cookie text) is removed first, so what remains is the section's own text. Pages with too little own text to
 * compare are skipped (the thin and stub checks cover them).
 */
export function templateScores(pages: Array<{ url: string; section: string; html: string }>): TemplateScore[] {
  const sets = pages.map((p) => ({ ...p, set: shingles(p.html) }));
  const sectionsOf = new Map<string, Set<string>>();
  for (const p of sets) for (const s of p.set) {
    const where = sectionsOf.get(s);
    if (where) where.add(p.section); else sectionsOf.set(s, new Set([p.section]));
  }
  const own = sets.map((p) => ({ ...p, set: new Set([...p.set].filter((s) => sectionsOf.get(s)!.size === 1)) }));
  const out: TemplateScore[] = [];
  for (const section of new Set(own.map((p) => p.section))) {
    const list = own.filter((p) => p.section === section && p.set.size >= MIN_SHINGLES);
    let best: TemplateScore | null = null;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const similarity = Math.round(jaccard(list[i].set, list[j].set) * 100) / 100;
      if (!best || similarity > best.similarity) best = { section, similarity, urls: [list[i].url, list[j].url] };
    }
    if (best) out.push(best);
  }
  return out;
}

// ── Redirects ─────────────────────────────────────────────────────────────────────────────────────

export interface RedirectCheck {
  requested: string;
  hops: Hop[];
  finalUrl: string | null;
  status: number | null;
  dropsPath: boolean;
  error?: string;
  /** Set by classifyRedirects on checks with a redirect hop. */
  madeBy?: RedirectMadeBy;
  missingHeaders?: string[];
  redirectServer?: string;
  siteServer?: string;
}

// Headers that differ per response (body, caching, cookies) or come from the application rather than the web
// server's own configuration: their absence on a redirect says nothing about who made it.
const IGNORED_HEADERS = new Set([
  'date', 'server', 'location', 'content-type', 'content-length', 'content-encoding', 'content-language',
  'content-disposition', 'transfer-encoding', 'connection', 'keep-alive', 'etag', 'last-modified', 'accept-ranges',
  'vary', 'cache-control', 'expires', 'pragma', 'age', 'set-cookie', 'link', 'refresh', 'x-powered-by',
  'x-pingback', 'x-redirect-by', 'x-robots-tag', 'x-served-by', 'x-timer', 'cf-cache-status', 'cf-ray',
  'x-litespeed-cache', 'alt-svc', 'nel', 'report-to', 'reporting-endpoints',
]);
const MAX_MISSING = 6;

function trimHop(h: Hop): Hop {
  if (!h.headerNames) return { url: h.url, status: h.status };
  const names = h.headerNames.filter((n) => !IGNORED_HEADERS.has(n) && !n.startsWith('x-cache') && !n.startsWith('x-wp-')).slice(0, 40);
  return { url: h.url, status: h.status, headerNames: names, ...(h.server ? { server: h.server } : {}) };
}

const serverName = (s?: string) => (s ?? '').trim().split(/[\s/(]/)[0].toLowerCase();

const normPath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';

/** True when a request for a path ends on the home page, or on another host without that path. */
export function dropsPath(requested: string, finalUrl: string): boolean {
  const r = new URL(requested), f = new URL(finalUrl);
  const rp = normPath(r.pathname), fp = normPath(f.pathname);
  if (rp === '/') return false;
  return fp === '/' || (r.host !== f.host && fp !== rp);
}

export function redirectCheck(requested: string, res: Fetched | null, error?: string): RedirectCheck {
  if (!res) return { requested, hops: [], finalUrl: null, status: null, dropsPath: false, error: error ?? 'no answer' };
  const finalUrl = res.finalUrl ?? requested;
  return { requested, hops: (res.hops ?? []).map(trimHop), finalUrl, status: res.status, dropsPath: dropsPath(requested, finalUrl) };
}

/**
 * Compares each check's first 3xx response with the canonical home page's 200 response. A path-dropping redirect
 * that lacks two or more of the site's own headers, or names another server, is `before_web_server` (host or
 * registrar forwarding: .htaccess never sees the request). Same headers and server = `web_server`. No headers
 * recorded or mixed signals = `unknown`. An inference: Apache's `Header set` without `always` also leaves headers
 * off redirects the web server makes itself, so copy says "likely".
 */
export function classifyRedirects(checks: RedirectCheck[], canonical: string): RedirectCheck[] {
  const base = checks.find((c) => c.status === 200 && c.hops.length === 1 && !!c.hops[0].headerNames
    && new URL(c.requested).origin === canonical && new URL(c.requested).pathname === '/')?.hops[0];
  return checks.map((c) => {
    const hop = c.hops.find((h) => h.status >= 300 && h.status < 400);
    if (!hop) return c;
    if (!base?.headerNames || !hop.headerNames) return { ...c, madeBy: 'unknown' };
    const missing = base.headerNames.filter((n) => !hop.headerNames!.includes(n));
    const rs = serverName(hop.server), ss = serverName(base.server);
    const otherServer = !!rs && !!ss && rs !== ss;
    const madeBy: RedirectMadeBy = !missing.length && !otherServer ? 'web_server'
      : c.dropsPath && (missing.length >= 2 || otherServer) ? 'before_web_server' : 'unknown';
    return {
      ...c, madeBy,
      ...(missing.length ? { missingHeaders: missing.slice(0, MAX_MISSING) } : {}),
      ...(rs ? { redirectServer: rs } : {}),
      ...(ss ? { siteServer: ss } : {}),
    };
  });
}

/** www.example.com ↔ example.com; null for an IP address or a host with no counterpart. */
export function alternateOrigin(origin: string): string | null {
  const u = new URL(origin);
  if (/^[\d.]+$|:/.test(u.hostname) || !u.hostname.includes('.')) return null;
  const host = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
  return host.includes('.') ? `${u.protocol}//${host}` : null;
}

/** The origin whose home page answers 200 without leaving the site: the host the site checks should read. */
export function canonicalOrigin(homeChecks: RedirectCheck[], fallback: string): string {
  const hit = homeChecks.find((c) => c.status != null && c.status >= 200 && c.status < 300 && c.finalUrl && sameSite(c.finalUrl, fallback));
  return hit ? new URL(hit.finalUrl!).origin : fallback;
}

// ── Sections, scope and recommendations ───────────────────────────────────────────────────────────

export interface SectionResult {
  section: string;
  /** URLs of this section in the sitemap files read (or links on the home page). */
  urlCount: number;
  sampled: string[];
  audited: number;
  thin: number;
  littleText: number;
  stubs: number;
  templateSimilarity: number | null;
  template: boolean;
  /** Thin sampled deep pages (not hubs, not utility pages): the ones a full-priority thin rec is about. */
  thinDeep: number;
  /** deepCount × thin share of the sampled deep pages; an estimate, null when none is thin or every deep URL was
   *  audited. Hubs and utility pages never extrapolate. */
  estimatedThin: number | null;
}

export function sectionResults(sections: SectionCount[], pages: PageResult[], templates: TemplateScore[]): SectionResult[] {
  return sections.map(({ section, urlCount, deepCount }) => {
    const sampled = pages.filter((p) => p.section === section && p.role !== 'home');
    const audited = sampled.filter((p) => p.words != null);
    const thin = audited.filter((p) => p.thin).length;
    const deep = audited.filter((p) => p.role === 'deep' && !isUtilityPage(p.url));
    const thinDeep = deep.filter((p) => p.thin).length;
    const t = templates.find((x) => x.section === section);
    return {
      section, urlCount,
      sampled: sampled.map((p) => p.url),
      audited: audited.length,
      thin,
      littleText: audited.filter((p) => p.rendering !== 'server-rendered').length,
      stubs: audited.filter((p) => p.stub).length,
      templateSimilarity: t?.similarity ?? null,
      template: (t?.similarity ?? 0) >= TEMPLATE_SIMILARITY,
      thinDeep,
      estimatedThin: thinDeep && deepCount > deep.length ? Math.round((deepCount * thinDeep) / deep.length) : null,
    };
  }).filter((s) => s.sampled.length > 0);
}

/** Site-level sentences for the dashboard summary, e.g. "3 of 11 audited pages have little text without JavaScript". */
export function siteSummary(pages: PageResult[]): string[] {
  const audited = pages.filter((p) => p.words != null);
  if (!audited.length) return [];
  const n = audited.length;
  const of = (k: number, what: string) => `${k} of ${plural(n, 'audited page')} ${what}`;
  const out = [
    of(audited.filter((p) => p.rendering !== 'server-rendered').length, 'have little text without JavaScript'),
    of(audited.filter((p) => p.thin).length, `have under ${THIN_WORDS} words in the HTML response`),
  ];
  const stubs = audited.filter((p) => p.stub).length;
  if (stubs) out.push(of(stubs, 'carry only a heading and a short description'));
  const noSchema = audited.filter((p) => !p.schemaTypes?.length).length;
  out.push(of(noSchema, 'have no JSON-LD'));
  return out.map((s) => s.replace(/^(\d+) of 1 audited page have/, '$1 of 1 audited page has'));
}

export interface SiteRecommendation {
  key: string;
  priority: string;
  category: string;
  issue: string;
  fix: string;
  section?: string;
  urls?: string[];
}

function foundPhrase(s: SectionResult, source: SampleSource): string {
  return `${plural(s.urlCount, 'URL')} ${source === 'sitemap' ? 'in the sitemap' : 'linked from the home page'}`;
}

export function sectionRecommendations(sections: SectionResult[], pages: PageResult[], source: SampleSource): SiteRecommendation[] {
  const recs: SiteRecommendation[] = [];
  for (const s of sections) {
    if (!s.audited) continue;
    const urls = (pick: (p: PageResult) => boolean | undefined) => pages.filter((p) => p.section === s.section && p.role !== 'home' && pick(p)).map((p) => p.url);
    const est = s.estimatedThin != null ? `; estimate: about ${plural(s.estimatedThin, 'page')} like this` : '';
    const deepAudited = pages.filter((p) => p.section === s.section && p.role === 'deep' && p.words != null && !isUtilityPage(p.url)).length;
    if (!s.thinDeep && s.thin) {
      // Only hubs or contact/about/legal pages are thin: short by nature, a note and never an estimate.
      recs.push({
        key: 'section_thin', priority: 'low', category: 'Content', section: s.section, urls: urls((p) => p.thin),
        issue: `Note, section ${s.section}: ${s.thin === 1 ? 'a hub or utility page has' : `${s.thin} hub or utility pages have`} under ${THIN_WORDS} words in the HTML response`,
        fix: 'Hub, contact, about and legal pages are often short, and that is fine. If the page should be quoted, give it a short opening paragraph that says what the section or company is and for whom. Do not pad.',
      });
    } else if (s.thinDeep) {
      recs.push({
        key: 'section_thin', priority: s.thinDeep === deepAudited ? 'high' : 'medium', category: 'Content', section: s.section, urls: urls((p) => p.thin),
        issue: `Section ${s.section}: ${s.thin} of ${s.audited} sampled pages have under ${THIN_WORDS} words in the HTML response (${foundPhrase(s, source)}${est})`,
        fix: 'Pages in one section usually share a template, so the fix belongs in the template or the content source, not page by page. Put the page\'s own text in the HTML response (server-side rendering or prerendering) and give each page real content: what it is, for whom, and the facts behind it. Do not pad.',
      });
    }
    if (s.template) {
      recs.push({
        key: 'section_template_text', priority: 'medium', category: 'Content', section: s.section, urls: s.sampled,
        issue: `Section ${s.section}: sampled pages share ${Math.round((s.templateSimilarity ?? 0) * 100)}% of their own text (navigation and footer excluded)`,
        fix: 'Near-identical text across pages reads as duplicates, often generated fallback sentences or untranslated copies. Give each page its own text; until it has some, keep the page out of the sitemap and consider noindex.',
      });
    }
    if (s.stubs) {
      recs.push({
        key: 'section_stub_pages', priority: 'high', category: 'Technical', section: s.section, urls: urls((p) => p.stub),
        issue: `Section ${s.section}: ${s.stubs} of ${s.audited} sampled pages carry only a heading and a short description`,
        fix: 'The HTML response looks like a prerender or server render that fell back to a stub. Check the prerender step for this template: the full page text should be in the HTML response, not only after JavaScript runs.',
      });
    }
  }
  return recs;
}

export function redirectRecommendation(checks: RedirectCheck[], canonical: string): SiteRecommendation | null {
  const dropping = checks.filter((c) => c.dropsPath);
  if (!dropping.length) return null;
  const examples = dropping.slice(0, 3).map((c) => `${c.requested} → ${c.finalUrl}`).join('; ');
  const path = new URL(dropping[0].requested).pathname;
  const keep = `Make the redirect keep the path, so ${path} ends on ${canonical}${path}. AI crawlers that follow it now get the home page instead of the file or page.`;
  const base = { key: 'redirect_drops_path', priority: 'high', category: 'Technical', urls: dropping.map((c) => c.requested) };
  const forwarded = dropping.find((c) => c.madeBy === 'before_web_server');
  if (forwarded) {
    return {
      ...base,
      issue: `Redirect drops the path, likely host or registrar forwarding: ${examples}`,
      fix: `${keep} The redirect is likely made before the web server: ${redirectEvidence(forwarded)}. ` +
        `${hostForwardingStep(forwarded, canonical)} Then the .htaccess rule in the fix brief keeps the path and query string.`,
    };
  }
  if (dropping.every((c) => c.madeBy === 'web_server')) {
    return {
      ...base,
      issue: `Redirect drops the path: ${examples}`,
      fix: `${keep} The redirect carries the same headers as the site, so the site's own web server likely makes it: ` +
        'change that rule (.htaccess, server config or the CMS redirect setting). The fix brief has an .htaccess rule.',
    };
  }
  return { ...base, issue: `Redirect drops the path: ${examples}`, fix: `${keep} The fix brief has an .htaccess rule. ${REDIRECT_HOSTING_NOTE}` };
}

/** Days that count as "every URL has the same lastmod" only from this many dated URLs. */
export const LASTMOD_MIN_URLS = 10;

export function sitemapRecommendations(found: SiteUrls): SiteRecommendation[] {
  if (found.source !== 'sitemap' || !found.from) return [];
  const recs: SiteRecommendation[] = [];
  if (!found.robotsListsSitemap) {
    recs.push({
      key: 'sitemap_not_in_robots', priority: 'low', category: 'AI access', urls: [found.from],
      issue: `robots.txt has no Sitemap: line (the sitemap was found at ${found.from})`,
      fix: `Add "Sitemap: ${found.from}" on its own line in robots.txt. Crawlers that do not guess the usual paths find the sitemap there.`,
    });
  }
  const days = (found.lastmods ?? []).map((d) => d.slice(0, 10));
  if (days.length >= LASTMOD_MIN_URLS && new Set(days).size === 1) {
    recs.push({
      key: 'sitemap_lastmod_identical', priority: 'low', category: 'Technical', urls: [found.from],
      issue: `All ${plural(days.length, 'URL')} with a lastmod in the sitemap${found.partial ? ' files read' : ''} have the same date (${days[0]})`,
      fix: 'lastmod should be the date the page\'s content last changed. One date on every URL usually means the sitemap is stamped when it is generated. Google uses lastmod only when it is consistently accurate, and Bing uses it to schedule crawls. Take the date from the content\'s own modified date, or leave lastmod out.',
    });
  }
  return recs;
}

// ── Orchestration ─────────────────────────────────────────────────────────────────────────────────

export interface SiteAudit {
  scope: AuditScope;
  pages: PageResult[];
  sections: SectionResult[];
  redirects: RedirectCheck[];
  canonicalOrigin: string;
  summary: string[];
  recommendations: SiteRecommendation[];
}

export interface SiteAuditInput {
  /** The home page already fetched by geo-analyze (canonical host). */
  homeUrl: string;
  homeHtml: string;
  homeStatus: number;
  /** The home page's X-Robots-Tag header (null when absent). */
  homeXRobotsTag?: string | null;
  /** The origin the user entered (redirects are checked on it and on its www/bare counterpart). */
  enteredOrigin: string;
  robotsTxt: string;
  get: Getter;
  /** Page fetches not started by then are reported as not audited (time budget). */
  deadline: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export async function auditSite(input: SiteAuditInput): Promise<SiteAudit> {
  const { get } = input;
  const origin = new URL(input.homeUrl).origin;
  const found = await discoverSiteUrls(origin, input.robotsTxt, input.homeHtml, get);
  const { picks, sections } = samplePages(input.homeUrl, found.urls);
  const home = picks[0];
  const homeResult = analyzePage(home, input.homeHtml, input.homeStatus, undefined, input.homeXRobotsTag);

  const htmlByUrl = new Map<string, string>([[home.url, input.homeHtml]]);
  const fetched = await runPaced(picks.slice(1), async (pick) => {
    const r = await get(pick.url, PAGE_FETCH);
    if (ok(r)) htmlByUrl.set(pick.url, r.body);
    return r;
  }, { deadline: input.deadline, now: input.now, sleep: input.sleep });

  const pages: PageResult[] = [homeResult];
  const notAudited: AuditScope['notAudited'] = [];
  for (const f of fetched) {
    const { item } = f;
    if (f.skipped) { notAudited.push({ url: item.url, reason: 'time_budget' }); pages.push({ ...item, status: null, error: 'not audited (time budget)' }); continue; }
    if (f.error || !f.result) { notAudited.push({ url: item.url, reason: 'fetch_failed' }); pages.push({ ...item, status: null, error: f.error ?? 'no answer' }); continue; }
    if (!ok(f.result)) { notAudited.push({ url: item.url, reason: 'http_status', status: f.result.status }); pages.push({ ...item, status: f.result.status, error: `HTTP ${f.result.status}` }); continue; }
    pages.push(analyzePage(item, f.result.body, f.result.status, f.result.finalUrl, f.result.headers?.get('x-robots-tag') ?? null));
  }

  const templates = templateScores(pages.filter((p) => htmlByUrl.has(p.url) && p.role !== 'home').map((p) => ({ url: p.url, section: p.section, html: htmlByUrl.get(p.url)! })));
  const sectionRows = sectionResults(sections, pages, templates);

  // Redirects: the fixed paths plus one deep page, on the entered host and its www/bare counterpart.
  const deep = picks.find((p) => p.role === 'deep') ?? picks.find((p) => p.role === 'hub');
  const paths = [...REDIRECT_PATHS, ...(deep ? [new URL(deep.url).pathname] : [])];
  const hosts = [...new Set([input.enteredOrigin, origin, alternateOrigin(origin)].filter((h): h is string => !!h))];
  const targets = hosts.flatMap((h) => paths.map((p) => `${h}${p}`));
  const redirectRuns = await runPaced(targets, (url) => get(url, REDIRECT_FETCH), {
    deadline: Math.max(input.deadline, (input.now ?? Date.now)()) + 15_000, concurrency: 2, gapMs: 200, now: input.now, sleep: input.sleep,
  });
  const checked = redirectRuns.map((r) => redirectCheck(r.item, r.result ?? null, r.skipped ? 'not checked (time budget)' : r.error));
  const canonical = canonicalOrigin(checked.filter((c) => new URL(c.requested).pathname === '/' && new URL(c.requested).origin === input.enteredOrigin), origin);
  const redirects = classifyRedirects(checked, canonical);

  const scope: AuditScope = {
    mode: 'site', source: found.source, from: found.from, partial: found.partial, urlsFound: found.urls.length,
    audited: pages.filter((p) => p.words != null).map((p) => p.url), notAudited,
  };
  const recommendations = [
    ...sectionRecommendations(sectionRows, pages, found.source),
    ...[redirectRecommendation(redirects, canonical)].filter((r): r is SiteRecommendation => !!r),
    ...pageSignalRecommendations(pages.filter((p) => p.signals).map((p) => ({ url: p.url, signals: p.signals! })), true),
    ...sitemapRecommendations(found),
  ];
  return { scope, pages, sections: sectionRows, redirects, canonicalOrigin: canonical, summary: siteSummary(pages), recommendations };
}
