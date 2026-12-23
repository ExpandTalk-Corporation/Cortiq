import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from '../_shared/supabase.ts';
import { loadAnthropicKey } from '../_shared/anthropic-key-store.ts';
import { safeFetch } from '../_shared/safe-fetch.ts';
import { analyzeCitability as scorePageCitability } from '../_shared/geo/citability.ts';
import { buildGeoFacts, finalizeGeoNote, geoLiterals, geoNoteErrors, geoPrompt, type GeoPageInput } from '../_shared/geo/citability-review.ts';
import { checkAiBudget, recordAiUsage } from '../_shared/ai-budget.ts';
import {
  AI_CRAWLERS, CITATION_CRAWLERS, parseRobots, checkLlmsTxt, checkRendering, checkSecurityHeaders,
  type CrawlerAccess, type LlmsTxtCheck, type RenderingCheck, type SecurityHeaders, checkHeadingOrder, checkControlNames, type HeadingSkip, type ControlNames,
  countRawWords, rawWordsPhrase, schemaRecommendation, auditScopeLine, LIGHTHOUSE_WIDTHS } from '../_shared/geo/site-checks.ts';
import { ARD_PATHS, validateArd, type AiCatalogCheck } from '../_shared/geo/ard.ts';
import { runUaProbe, type UaProbe } from '../_shared/geo/ua-probe.ts';
import { extractSchemaTypes, jsonLdNodes, nodeTypes } from '../_shared/geo/json-ld.ts';
import { auditSite, isUtilityPage, sameSite, siteScopeLine, type SiteAudit } from '../_shared/geo/site-sample.ts';
import { pageSignals, pageSignalRecommendations } from '../_shared/geo/page-signals.ts';

// Score model version stored with each audit. v2 (2026-10) adds deterministic passage
// citability, 14 AI crawlers with proper robots.txt groups, llms.txt validation,
// JavaScript-rendering and security-header checks, and rebalances the weights.
// v3 (2026-12) scores citability with English or Swedish patterns by page language; a page in another
// language gets an overall score without citability (the other weights renormalised).
// v4 (2026-12) reads every registry bot in robots.txt (RFC 9309 group merging and longest match) and scores
// the registry's citation and agentic bots of the main answer vendors, never training crawlers.
// v5 (2026-12) counts page words once (countRawWords: noscript fallback included, head excluded) for the
// content score and the rendering check, and accepts WebSite/Organization as the home page's schema type.
// Site mode (2026-12) adds page checks on a sample of pages and does not change the model: the stored scores are
// still computed from the home page and the site files, so site score = home page score.
// v6 (2026-12) stores per-passage signals (long sentences, direct answer, figures, named sources,
// back-references) and reads the ARD manifest at /.well-known/ard.json first; scores are unchanged.
// v7 (2026-12) reads each paragraph and list item as its own line: list items without a full stop are no
// longer one long sentence, short list items stay in the passage, and "Ett exempel:" / "an example" count
// as examples. Citability scores change.
// v8 (2026-12) counts only blocks of 60+ words as passages (cards, feature boxes and hero text are not scored),
// samples a deep page per section first, estimates thin pages from deep pages only and never flags a hub or a
// contact/about/legal page as high-priority thin content. Citability scores and site-mode findings are
// not directly comparable with v7.
// 2026-12-23: schema depth, robots directives and sitemap checks (page-signals.ts) are recommendations without
// score weight, so v8 scores stay comparable and the dashboard can compare runs.
const SCORE_VERSION = 8;
const GEO_UA = 'CortIQ-GEO-Audit/2.0';
/** Site mode stops starting page fetches after this; pages left are stored as "not audited (time budget)". */
const SITE_BUDGET_MS = 75_000;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const supabase = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
);

// SSRF guard for the caller-supplied audit URL.
const PRIVATE_HOST = /^(localhost$|127\.|10\.|192\.168\.|169\.254\.|::1$|fe80:|fc|fd|0\.0\.0\.0$)/i;
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;
async function assertSafeUrl(raw: string): Promise<string> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only http(s) URLs allowed');
  const host = u.hostname.toLowerCase();
  if (PRIVATE_HOST.test(host) || PRIVATE_172.test(host) || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('Blocked host');
  }
  try {
    const ips = await Deno.resolveDns(host, 'A');
    for (const ip of ips) if (PRIVATE_HOST.test(ip) || PRIVATE_172.test(ip)) throw new Error('Blocked host');
  } catch (_) { /* resolver unavailable — literal checks above still apply */ }
  return u.toString();
}

// ── HTML helpers ──────────────────────────────────────────────────────────────

function extractMeta(html: string, name: string): string {
  const m = html.match(
    new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i')
  ) || html.match(
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${name}["']`, 'i')
  );
  return m?.[1]?.trim() ?? '';
}

function extractTitle(html: string): string {
  return html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ?? '';
}

function extractCanonical(html: string): string {
  return html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1]?.trim() ?? '';
}

function extractH1s(html: string): string[] {
  return [...html.matchAll(/<h1[^>]*>([^<]*(?:<(?!\/h1>)[^<]*)*)<\/h1>/gi)]
    .map(m => m[1].replace(/<[^>]+>/g, '').trim())
    .filter(Boolean);
}

function extractH2s(html: string): string[] {
  return [...html.matchAll(/<h2[^>]*>([^<]*(?:<(?!\/h2>)[^<]*)*)<\/h2>/gi)]
    .map(m => m[1].replace(/<[^>]+>/g, '').trim())
    .filter(Boolean)
    .slice(0, 10);
}

function extractDates(html: string, httpLastModified: string | null): { published: string | null; modified: string | null } {
  let published: string | null =
    extractMeta(html, 'article:published_time') ||
    extractMeta(html, 'og:article:published_time') ||
    extractMeta(html, 'date') ||
    null;

  let modified: string | null =
    extractMeta(html, 'article:modified_time') ||
    extractMeta(html, 'og:article:modified_time') ||
    extractMeta(html, 'og:updated_time') ||
    null;

  // JSON-LD datePublished / dateModified
  for (const item of jsonLdNodes(html)) {
    if (!published && typeof item.datePublished === 'string') published = item.datePublished;
    if (!modified && typeof item.dateModified === 'string') modified = item.dateModified;
  }

  // Fall back to HTTP Last-Modified
  if (!modified && httpLastModified) modified = httpLastModified;

  return { published, modified };
}

function extractLocalBusinessData(html: string): {
  hasAddress: boolean; hasTelephone: boolean; hasOpeningHours: boolean; hasPriceRange: boolean;
} | null {
  const localBusinessTypes = ['LocalBusiness', 'Restaurant', 'Store', 'Hotel', 'MedicalBusiness', 'AutomotiveBusiness'];
  for (const item of jsonLdNodes(html)) {
    if (nodeTypes(item).some(t => localBusinessTypes.includes(t))) {
      return {
        hasAddress: !!(item.address || item.streetAddress),
        hasTelephone: !!(item.telephone || item.phone),
        hasOpeningHours: !!(item.openingHours || item.openingHoursSpecification),
        hasPriceRange: !!item.priceRange,
      };
    }
  }
  return null;
}

// ── Scoring ───────────────────────────────────────────────────────────────────

function scoreContent(f: Record<string, unknown>): number {
  let score = 0;
  if ((f.h1Count as number) >= 1) score += 25;
  if ((f.metaDescription as string)?.length > 50) score += 25;
  if ((f.wordCount as number) >= 300) score += 25;
  else if ((f.wordCount as number) >= 150) score += 12;
  if ((f.h2Count as number) >= 2) score += 15;
  if (f.hasAuthorSignal) score += 10;
  return Math.min(score, 100);
}

function scoreTechnical(f: Record<string, unknown>, rendering: RenderingCheck, security: SecurityHeaders): number {
  let score = 0;
  if (f.isHttps) score += 15;
  if (f.hasCanonical) score += 10;
  if (f.hasOgTitle) score += 10;
  if (f.hasOgDescription) score += 10;
  if (f.hasTitle) score += 10;
  // AI crawlers rarely execute JavaScript: the content must be in the HTML.
  score += rendering.verdict === 'server-rendered' ? 25 : rendering.verdict === 'partly' ? 10 : 0;
  score += Object.values(security).filter(Boolean).length * 4;
  return Math.min(score, 100);
}

function scoreSchema(
  types: string[],
  localBusiness: { hasAddress: boolean; hasTelephone: boolean; hasOpeningHours: boolean; hasPriceRange: boolean } | null
): number {
  if (types.length === 0) return 0;
  let score = 30;
  const highValue = ['Article', 'NewsArticle', 'BlogPosting', 'FAQPage', 'HowTo', 'Product', 'Review', 'SoftwareApplication', 'Service', 'Event'];
  const orgTypes = ['Organization', 'Person', 'LocalBusiness', 'WebSite'];
  if (types.some(t => highValue.includes(t))) score += 35;
  if (types.some(t => orgTypes.includes(t))) score += 20;
  // LocalBusiness completeness bonus: agents need address/phone/hours to act on data
  if (localBusiness) {
    if (localBusiness.hasAddress) score += 3;
    if (localBusiness.hasTelephone) score += 3;
    if (localBusiness.hasOpeningHours) score += 3;
    if (localBusiness.hasPriceRange) score += 1;
  }
  if (types.includes('speakable') || types.includes('Speakable')) score += 15;
  return Math.min(score, 100);
}

// AI access: citation/search crawlers that can read the site (80) + a usable llms.txt (20).
function scoreCrawlers(access: Record<string, CrawlerAccess>, llms: LlmsTxtCheck): number {
  const reach = CITATION_CRAWLERS.reduce((sum, c) => sum + (access[c] === 'allowed' ? 1 : 0), 0);
  let score = (reach / CITATION_CRAWLERS.length) * 80;
  if (llms.present) score += 10;
  if (llms.present && llms.issues.length === 0) score += 10;
  return Math.round(score);
}

function scoreFreshness(modified: string | null, published: string | null): number {
  const dateStr = modified ?? published;
  if (!dateStr) return 0;
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return 0;
  const daysSince = (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24);
  if (daysSince <= 30)  return 100;
  if (daysSince <= 90)  return 80;
  if (daysSince <= 180) return 60;
  if (daysSince <= 365) return 40;
  if (daysSince <= 730) return 20;
  return 10; // has a date but very old
}

// Weights follow the GEO audit toolkit, with citability as the largest single factor. When the page
// language has no citability patterns (cit = null), the other weights are scaled up to sum to 1.
function overallScore(cit: number | null, c: number, t: number, s: number, cr: number, fr: number): number {
  const rest = c * 0.20 + t * 0.20 + s * 0.15 + cr * 0.10 + fr * 0.10;
  return Math.round(cit === null ? rest / 0.75 : cit * 0.25 + rest);
}

// Same-origin links in the page's <nav>/<header>, as candidates for the llms.txt draft in the fix brief.
function extractKeyLinks(html: string, pageUrl: string): Array<{ text: string; url: string }> {
  const origin = new URL(pageUrl).origin;
  const seen = new Set<string>();
  const out: Array<{ text: string; url: string }> = [];
  for (const block of html.matchAll(/<(nav|header)\b[\s\S]*?<\/\1>/gi)) {
    for (const a of block[0].matchAll(/<a\b[^>]*\bhref=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      let url: URL;
      try { url = new URL(a[1], pageUrl); } catch { continue; }
      if (url.origin !== origin) continue;
      url.search = '';
      const text = a[2].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 80 || seen.has(url.href)) continue;
      seen.add(url.href);
      out.push({ text, url: url.href });
      if (out.length >= 15) return out;
    }
  }
  return out;
}

type Fetched = PromiseSettledResult<{ status: number; body: string; headers: Headers }>;

// The ARD manifest (Lighthouse Agentic Browsing "ard-schema"): /.well-known/ard.json first, then the older
// /.well-known/ai-catalog.json. An SPA fallback answers any path with HTML 200, so only a JSON content
// type counts as present.
function checkAiCatalog(results: Fetched[]): AiCatalogCheck {
  for (const [i, r] of results.entries()) {
    if (r.status !== 'fulfilled' || r.value.status < 200 || r.value.status >= 300) continue;
    if (!(r.value.headers.get('content-type') ?? '').includes('json')) continue;
    const path = ARD_PATHS[i];
    let json: unknown;
    try { json = JSON.parse(r.value.body); } catch { return { present: true, valid: false, path, entries: 0, issues: ['Not valid JSON'] }; }
    const v = validateArd(json);
    return { present: true, valid: v.valid, path, entries: v.entries, issues: v.issues };
  }
  return { present: false, valid: false, path: null };
}

// ── Recommendations ───────────────────────────────────────────────────────────

function buildRecommendations(
  f: Record<string, unknown>,
  schemaTypes: string[],
  crawlerAccess: Record<string, CrawlerAccess>,
  llms: LlmsTxtCheck,
  rendering: RenderingCheck,
  security: SecurityHeaders,
  citability: ReturnType<typeof scorePageCitability>,
  localBusiness: { hasAddress: boolean; hasTelephone: boolean; hasOpeningHours: boolean; hasPriceRange: boolean } | null,
  freshnessScore: number,
  pageModified: string | null,
  aiCatalog: AiCatalogCheck,
  headingSkips: HeadingSkip[],
  controlNames: ControlNames,
  uaProbe: UaProbe,
  url: string,
): Array<{ key: string; priority: string; category: string; issue: string; fix: string }> {
  // `key` is a stable id per check: the fix brief (_shared/geo/fix-brief.ts) adds drafts and verify steps by it.
  const recs: Array<{ key: string; priority: string; category: string; issue: string; fix: string }> = [];

  if (!llms.present) {
    recs.push({ key: 'llms_missing', priority: 'medium', category: 'AI access', issue: 'No llms.txt file found', fix: 'Create /llms.txt in the site root: a "# Site name" heading, a "> one-line summary", and "## " sections linking to your key pages.' });
  } else if (llms.issues.length > 0) {
    recs.push({ key: 'llms_structure', priority: 'low', category: 'AI access', issue: `llms.txt structure: ${llms.issues.join('; ')}`, fix: 'Follow the llms.txt format (llmstxt.org): H1 name, blockquote summary, H2 sections with markdown links.' });
  }
  // 'javascript-only' means an empty app shell with almost no server-delivered text (JS_ONLY_MAX_WORDS);
  // any real text, a noscript fallback included, makes it 'partly' with the count shown.
  if (rendering.verdict === 'javascript-only') {
    recs.push({ key: 'rendering_js_only', priority: 'high', category: 'Technical', issue: `Content needs JavaScript${rendering.framework ? ` (${rendering.framework})` : ''}: ${rawWordsPhrase(rendering)} in the HTML response`, fix: 'Most AI crawlers do not run JavaScript. Use server-side rendering or prerendering so the text is in the HTML response.' });
  } else if (rendering.verdict === 'partly') {
    const noscript = (rendering.noscriptWords ?? 0) > 0;
    recs.push({ key: 'rendering_partly', priority: 'medium', category: 'Technical', issue: `Little text without JavaScript (${rawWordsPhrase(rendering)})`, fix: noscript ? 'The noscript fallback is read by crawlers that do not run JavaScript. Check that it, or the HTML response itself, carries the main content and not only a summary.' : 'Check that the main content is in the HTML response and not loaded later by JavaScript.' });
  }
  if (citability.passages === 0) {
    recs.push({ key: 'citability_none', priority: 'high', category: 'Citability', issue: 'No quotable text passages found in the HTML (sections of 60+ words under a heading)', fix: 'Add sections of 2–3 paragraphs under clear headings; cards, feature boxes and hero text are too short to be quoted. AI answers quote self-contained passages of roughly 130–170 words.' });
  } else if (!citability.reliable) {
    recs.push({ key: 'citability_unsupported_language', priority: 'low', category: 'Citability', issue: 'Citability not scored: the page language is neither English nor Swedish', fix: 'The passage patterns exist for English and Swedish only, so the overall score leaves citability out. Check by hand that key sections open with a direct answer, use concrete numbers and named sources, and make sense on their own.' });
  } else if (citability.score < 50) {
    const example = citability.language === 'sv' ? '"X är …"' : '"X is …"';
    const pronouns = citability.language === 'sv' ? '"detta" or "den"' : '"this" or "it"';
    recs.push({ key: 'citability_low', priority: 'high', category: 'Citability', issue: `Low passage citability (${citability.score}/100 across ${citability.passages} passages)`, fix: `Start sections with a direct answer (${example}), use concrete numbers and named sources, and write passages that make sense on their own without ${pronouns} pointing elsewhere.` });
  }
  if (citability.declaredLanguage && citability.language !== 'other' && citability.declaredLanguage !== citability.language) {
    const declared = citability.declaredLanguage === 'other' ? 'another language' : `"${citability.declaredLanguage}"`;
    recs.push({ key: 'html_lang_mismatch', priority: 'medium', category: 'Technical', issue: `<html lang> says ${declared} but the text reads as ${citability.language === 'sv' ? 'Swedish' : 'English'}`, fix: `Set <html lang="${citability.language}"> so crawlers and AI systems read the page in the right language.` });
  } else if (!citability.declaredLanguage) {
    const code = citability.language === 'other' ? 'the page\'s language code' : `"${citability.language}"`;
    recs.push({ key: 'html_lang_missing', priority: 'low', category: 'Technical', issue: 'No lang attribute on <html>', fix: `Add lang=${code} to the <html> tag so crawlers and AI systems know the page language.` });
  }
  const ardFields = 'entries[] with identifier (urn:air:…), displayName, type, url or data, and 2–5 representativeQueries';
  const agentResources = llms.agentResources ?? [];
  if (!aiCatalog.present && agentResources.length) {
    // llms.txt points agents to an API or MCP server: the manifest is how they find it, not an extra.
    recs.push({ key: 'ai_catalog_missing', priority: 'medium', category: 'AI access', issue: `No ARD manifest at /.well-known/ard.json, but llms.txt names an API or MCP server (${agentResources.length} line${agentResources.length === 1 ? '' : 's'})`, fix: `Publish /.well-known/ard.json (served as application/json) listing the API and MCP resources llms.txt mentions: ${ardFields}. Lighthouse 13.5+ reads ard.json; /.well-known/ai-catalog.json is the older location. A draft is in the fix brief.` });
  } else if (!aiCatalog.present) {
    recs.push({ key: 'ai_catalog_missing', priority: 'low', category: 'AI access', issue: 'No ARD manifest at /.well-known/ard.json or /.well-known/ai-catalog.json', fix: `Publish /.well-known/ard.json (served as application/json) if the site has an API, MCP server or other agent-facing resource: ${ardFields}. Lighthouse 13.5+ reads ard.json; ai-catalog.json is the older location. Skip it if the site has no agent-facing resources: Lighthouse then marks the audit not applicable.` });
  } else if (!aiCatalog.valid) {
    const issues = aiCatalog.issues ?? [];
    recs.push({ key: 'ai_catalog_invalid', priority: 'medium', category: 'AI access', issue: `${aiCatalog.path ?? '/.well-known/ard.json'} is incomplete: ${issues.join('; ') || 'not valid JSON'}`, fix: `Fix the manifest so agents and Lighthouse can read it. Required: ${ardFields}.${aiCatalog.path === '/.well-known/ai-catalog.json' ? ' Also serve it at /.well-known/ard.json, the path Lighthouse 13.5+ reads first.' : ''}` });
  }
  const missingHeaders = [
    !security.hsts && 'Strict-Transport-Security',
    !security.csp && 'Content-Security-Policy',
    !security.contentTypeOptions && 'X-Content-Type-Options',
    !security.frameProtection && 'X-Frame-Options or frame-ancestors',
    !security.referrerPolicy && 'Referrer-Policy',
  ].filter(Boolean);
  if (missingHeaders.length >= 3) {
    recs.push({ key: 'security_headers', priority: 'low', category: 'Technical', issue: `Missing security headers: ${missingHeaders.join(', ')}`, fix: 'Add the missing headers at your web server or CDN. They protect visitors and are a basic trust signal.' });
  }
  if ((f.h1Count as number) === 0) {
    recs.push({ key: 'h1_missing', priority: 'high', category: 'Content', issue: 'Missing H1 heading', fix: 'Add a clear H1 heading that describes the page topic.' });
  }
  if ((f.metaDescription as string)?.length < 50) {
    recs.push({ key: 'meta_description', priority: 'high', category: 'Technical', issue: 'Meta description missing or too short', fix: 'Write a meta description of 120–160 characters summarising the page content with relevant keywords.' });
  }
  if ((f.wordCount as number) < 300 && isUtilityPage(url)) {
    // Contact, about and legal pages are short by nature: a note, never high.
    recs.push({ key: 'thin_content', priority: 'low', category: 'Content', issue: `Thin content (${f.wordCount} words in the HTML response; a contact, about or legal page, often short by design)`, fix: 'A short page is fine here. If it should be quoted, give it an opening paragraph that says who the company is and what the page covers; do not pad.' });
  } else if ((f.wordCount as number) < 300) {
    recs.push({ key: 'thin_content', priority: 'high', category: 'Content', issue: `Thin content (${f.wordCount} words in the HTML response)`, fix: 'AI systems quote pages that answer questions with facts. Add real sections under clear headings: what the site offers and for whom, how it works or the method, and the sources or evidence behind it. There is no word target; do not pad the page.' });
  }
  const schemaRec = schemaRecommendation(url, schemaTypes);
  if (schemaRec) {
    recs.push({ ...schemaRec, priority: schemaRec.key === 'schema_missing' ? 'high' : 'medium', category: 'Schema' });
  }
  if (!f.hasCanonical) {
    recs.push({ key: 'canonical_missing', priority: 'medium', category: 'Technical', issue: 'Missing canonical tag', fix: 'Add <link rel="canonical"> to prevent duplicate content issues in AI indexing.' });
  }
  if (!f.hasOgTitle || !f.hasOgDescription) {
    recs.push({ key: 'open_graph', priority: 'medium', category: 'Technical', issue: 'Incomplete Open Graph tags', fix: 'Add og:title, og:description and og:image for better representation in AI-generated answers.' });
  }
  // Both checks read the HTML response only; on a JavaScript-only page there is nothing to judge.
  if (rendering.verdict !== 'javascript-only') {
    if (headingSkips.length > 0) {
      const first = headingSkips[0];
      const where = first.text ? ` (first: h${first.from} → h${first.to} at "${first.text}")` : ` (first: h${first.from} → h${first.to})`;
      recs.push({ key: 'heading_order', priority: 'low', category: 'AI access', issue: `Heading levels skip in the HTML response: ${headingSkips.length}${where}`, fix: 'Go down one level at a time (h1 → h2 → h3). Agents and screen readers use the heading levels as the page outline. Keep the look with CSS, not by picking a smaller heading.' });
    }
    const unnamed = controlNames.buttons + controlNames.links;
    if (unnamed > 0) {
      const parts = [controlNames.buttons && `${controlNames.buttons} button${controlNames.buttons === 1 ? '' : 's'}`, controlNames.links && `${controlNames.links} link${controlNames.links === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
      const examples = controlNames.examples?.length ? ` First found: ${controlNames.examples.map((e) => `\`${e}\``).join(', ')}.` : '';
      recs.push({ key: 'control_names', priority: 'medium', category: 'AI access', issue: `${parts} without an accessible name in the HTML response (same HTML at every screen width; controls shown only in the mobile or only in the desktop layout are counted too)`, fix: `Give every icon-only button and link a name an agent can read: visible text, aria-label, or alt text on the image inside.${examples} Lighthouse tests one width per run: check mobile (default, ${LIGHTHOUSE_WIDTHS.mobile} px wide) and desktop (--preset=desktop, ${LIGHTHOUSE_WIDTHS.desktop} px). Lighthouse Agentic Browsing counts these as an ill-formed accessibility tree.` });
    }
  }
  if ((f.h2Count as number) < 2) {
    recs.push({ key: 'few_subheadings', priority: 'medium', category: 'Content', issue: 'Few subheadings', fix: 'Structure content with H2/H3 headings. AI systems prefer well-structured pages.' });
  }

  const blockedCrawlers = Object.entries(crawlerAccess)
    .filter(([, v]) => v === 'blocked')
    .map(([k]) => k);
  if (blockedCrawlers.length > 0) {
    const blockedCitation = blockedCrawlers.filter((c) => CITATION_CRAWLERS.includes(c));
    recs.push({
      key: 'crawlers_blocked',
      priority: blockedCitation.length > 0 ? 'high' : 'low',
      category: 'Crawlers',
      issue: `${blockedCrawlers.join(', ')} blocked in robots.txt`,
      fix: blockedCitation.length > 0
        ? `${blockedCitation.join(', ')} feed AI search answers. Allow them if you want to be cited; blocking pure training crawlers (CCBot, Bytespider) is a separate choice.`
        : 'These are training or general-purpose crawlers. Blocking them does not affect AI search citations; keep it if that is your policy.',
    });
  }

  // UA probe: a possible CDN/WAF block, never stated as fact (_shared/geo/ua-probe.ts).
  const probeBlocked = uaProbe.results.filter((r) => r.status === 'blocked');
  if (probeBlocked.length > 0) {
    const answer = probeBlocked.filter((r) => CITATION_CRAWLERS.includes(r.bot));
    const codes = [...new Set(probeBlocked.map((r) => r.httpStatus ?? 0))].join('/');
    recs.push({
      key: 'ua_probe_blocked',
      priority: answer.length > 0 ? 'medium' : 'low',
      category: 'Crawlers',
      issue: `Possible CDN/WAF block: ${probeBlocked.map((r) => r.bot).join(', ')}`,
      fix: `The page answered these AI user agents with HTTP ${codes} or a block page, while the audit's own request loaded. ` +
        'If you want to be read and cited, check your CDN/WAF rules for AI bots (Cloudflare: Security → Bots, "Block AI bots" / AI Scrapers and Crawlers, or a custom rule on the user agent). ' +
        'This test sends imitated user agents from CortIQ servers; your CDN may treat the real bots, verified by IP and signature, differently.',
    });
  }

  // Freshness
  if (freshnessScore === 0) {
    recs.push({ key: 'freshness_no_date', priority: 'medium', category: 'Freshness', issue: 'No date signal found', fix: 'Add datePublished and dateModified to your JSON-LD schema so AI systems can assess content recency.' });
  } else if (freshnessScore <= 20) {
    const date = pageModified ? new Date(pageModified).toLocaleDateString('en-GB') : 'unknown';
    recs.push({ key: 'freshness_old', priority: 'medium', category: 'Freshness', issue: `Content not updated since ${date}`, fix: 'AI systems favour recently updated content. Review and update key pages, then update dateModified in your JSON-LD.' });
  }

  // LocalBusiness completeness
  if (localBusiness) {
    const missing = [];
    if (!localBusiness.hasAddress) missing.push('address');
    if (!localBusiness.hasTelephone) missing.push('telephone');
    if (!localBusiness.hasOpeningHours) missing.push('openingHours');
    if (!localBusiness.hasPriceRange) missing.push('priceRange');
    if (missing.length > 0) {
      recs.push({ key: 'local_business', priority: 'high', category: 'Schema', issue: `LocalBusiness schema missing: ${missing.join(', ')}`, fix: `AI agents need complete contact and hours data to act on your listing. Add the missing fields to your LocalBusiness JSON-LD: ${missing.map(f => `"${f}"`).join(', ')}.` });
    }
  }

  return recs;
}

// ── Claude citability analysis ────────────────────────────────────────────────
// Grounded: the page's measurements are {{mN}} facts (_shared/geo/citability-review.ts); a note with any
// other number gets one retry and is then dropped. Errors are thrown, never swallowed: the caller reports
// them in the response as `ai`.

async function analyzeCitability(
  page: GeoPageInput,
  anthropicKey: string,
  model: string,
  usage: { input: number; output: number },
): Promise<{ text: string; factIds: string[]; removedUrls: string[] } | { dropped: string[] }> {
  const facts = buildGeoFacts(page, new Date().toISOString().slice(0, 10));
  const literals = geoLiterals(page);
  const prompt = geoPrompt(page, facts);

  type Message = { role: 'user' | 'assistant'; content: string };
  const ask = async (messages: Message[]): Promise<string> => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': anthropicKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model, max_tokens: 400, messages }),
    });
    if (!res.ok) throw new Error(`AI provider returned ${res.status}`);
    const json = await res.json();
    usage.input += json.usage?.input_tokens ?? 0;
    usage.output += json.usage?.output_tokens ?? 0;
    if (json.stop_reason === 'refusal') throw new Error('AI provider declined the request');
    return String((json.content ?? []).find((b: { type: string }) => b.type === 'text')?.text ?? '').trim();
  };

  let text = await ask([{ role: 'user', content: prompt }]);
  let errors = geoNoteErrors(text, facts, literals);
  if (errors.length) {
    const retry = await ask([
      { role: 'user', content: prompt },
      { role: 'assistant', content: text || '(empty)' },
      { role: 'user', content: `Your answer broke the rules:\n${errors.join('\n')}\nWrite it again with every number as a fact token.` },
    ]);
    text = retry;
    errors = geoNoteErrors(text, facts, literals);
  }
  if (errors.length) return { dropped: errors };
  return finalizeGeoNote(text, facts, page.url);
}

// ── Main handler ──────────────────────────────────────────────────────────────

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const startMs = Date.now();

  try {
    const { siteId, url: rawUrl, mode } = await req.json();
    if (!siteId) throw new Error('siteId is required');

    // SECURITY: verify the caller owns this site — this function runs with the
    // service-role key, so without this check any authenticated user could run paid
    // Claude audits against any siteId.
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const { data: owned } = await supabase.from('sites').select('id').eq('id', siteId).eq('user_id', user.id).maybeSingle();
    if (!owned) {
      return new Response(JSON.stringify({ error: 'Forbidden' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Resolve URL: use provided URL or fall back to site domain
    let targetUrl = rawUrl?.trim();
    if (!targetUrl) {
      const { data: site } = await supabase.from('sites').select('url').eq('id', siteId).maybeSingle();
      if (!site?.url) throw new Error('No URL provided and site has no configured URL');
      targetUrl = site.url.startsWith('http') ? site.url : `https://${site.url}`;
    }
    if (!targetUrl.startsWith('http')) targetUrl = `https://${targetUrl}`;

    // SSRF: block private/loopback/metadata targets before any server-side fetch.
    targetUrl = await assertSafeUrl(targetUrl);

    // Site mode: the home page (or an explicit mode: 'site') samples pages by section; any other URL, or
    // mode: 'page', audits that one URL as before. Site files, the UA probe and the AI note run once either way.
    const siteMode = mode === 'site' || (mode !== 'page' && new URL(targetUrl).pathname === '/');
    const enteredOrigin = new URL(targetUrl).origin;

    // safeFetch re-validates SSRF safety on every redirect hop (a plain fetch follows redirects unchecked after
    // the one assertSafeUrl call above) and caps how much of the response is read into memory.
    const pageFetch = safeFetch(targetUrl, { maxBytes: 2_000_000, timeoutMs: 10000, headers: () => ({ 'User-Agent': GEO_UA }) });
    // The UA probe runs alongside; its verdicts wait for the page fetch, which is the baseline.
    const probePromise = runUaProbe(targetUrl, pageFetch.then((r) => r.status, () => null), safeFetch);
    // robots.txt, llms.txt and the ARD manifest are read on the host the page ends on when that is the same site
    // (www and the bare domain), so a host redirect that drops the path does not hide them.
    const pageFinal = await pageFetch.then((r) => r.finalUrl, () => undefined);
    const origin = pageFinal && sameSite(pageFinal, enteredOrigin) ? new URL(pageFinal).origin : enteredOrigin;
    const [pageRes, robotsRes, llmsRes, llmsFullRes, ardRes, aiCatalogRes] = await Promise.allSettled([
      pageFetch,
      safeFetch(`${origin}/robots.txt`, { maxBytes: 500_000, timeoutMs: 5000 }),
      safeFetch(`${origin}/llms.txt`, { maxBytes: 500_000, timeoutMs: 5000 }),
      // safeFetch has no HEAD mode; llms-full.txt's body is never read below (presence/content-type
      // only), so a capped GET in place of the previous HEAD is a harmless adaptation.
      safeFetch(`${origin}/llms-full.txt`, { maxBytes: 500_000, timeoutMs: 5000 }),
      ...ARD_PATHS.map((path) => safeFetch(`${origin}${path}`, { maxBytes: 200_000, timeoutMs: 5000 })),
    ]);

    // A blocked/failed main-page fetch — including an SSRF hit discovered on a redirect hop, which a
    // plain fetch would have silently followed — surfaces with the same error shape (thrown, caught by
    // the outer handler below) as a URL blocked before any fetch ever happens (assertSafeUrl above).
    if (pageRes.status === 'rejected') {
      throw pageRes.reason instanceof Error ? pageRes.reason : new Error(String(pageRes.reason));
    }

    const isOk = (r: { status: number }) => r.status >= 200 && r.status < 300;
    const httpLastModified = isOk(pageRes.value) ? (pageRes.value.headers.get('last-modified') ?? null) : null;
    const html = isOk(pageRes.value) ? pageRes.value.body : '';
    // A rejected promise on robots/llms/llms-full — a 404, an SSRF/redirect block, a timeout — behaves
    // exactly like "file not found" today: the file is treated as absent, never crashes the analysis.
    const robotsTxt = (robotsRes.status === 'fulfilled' && isOk(robotsRes.value)) ? robotsRes.value.body : '';
    // A soft 404 (an HTML page served at /llms.txt) is not an llms.txt file.
    const isTextFile = (r: PromiseSettledResult<{ status: number; headers: Headers }>) =>
      r.status === 'fulfilled' && isOk(r.value) && !(r.value.headers.get('content-type') ?? '').includes('text/html');
    const llms = checkLlmsTxt(
      isTextFile(llmsRes) ? (llmsRes as PromiseFulfilledResult<{ body: string }>).value.body : null,
      isTextFile(llmsFullRes),
    );
    const hasLlmsTxt = llms.present;
    const rendering = checkRendering(html);
    const security = checkSecurityHeaders(pageRes.value.headers);
    const citability = scorePageCitability(html);
    const aiCatalog = checkAiCatalog([ardRes, aiCatalogRes]);
    const headingSkips = checkHeadingOrder(html);
    const controlNames = checkControlNames(html);
    const uaProbe = await probePromise;

    let site: SiteAudit | null = null;
    if (siteMode) {
      site = await auditSite({
        homeUrl: pageFinal && sameSite(pageFinal, enteredOrigin) ? pageFinal : targetUrl,
        homeHtml: html,
        homeStatus: pageRes.value.status,
        homeXRobotsTag: pageRes.value.headers.get('x-robots-tag'),
        enteredOrigin,
        robotsTxt,
        get: (url, o) => safeFetch(url, { ...o, headers: () => ({ 'User-Agent': GEO_UA }) }),
        deadline: startMs + SITE_BUDGET_MS,
      });
    }

    // Parse HTML
    const title = extractTitle(html);
    const h1s = extractH1s(html);
    const h2s = extractH2s(html);
    const metaDescription = extractMeta(html, 'description');
    const ogTitle = extractMeta(html, 'og:title');
    const ogDescription = extractMeta(html, 'og:description');
    const canonical = extractCanonical(html);
    // The same count as rendering.textWords (one definition, countRawWords).
    const { words: wordCount, noscriptWords } = countRawWords(html);
    const schemaTypes = extractSchemaTypes(html);
    const { published: pagePublished, modified: pageModified } = extractDates(html, httpLastModified);
    const localBusiness = extractLocalBusinessData(html);

    const findings = {
      title,
      h1Count: h1s.length,
      h1s,
      h2Count: h2s.length,
      h2s,
      metaDescription,
      hasOgTitle: !!ogTitle,
      hasOgDescription: !!ogDescription,
      hasCanonical: !!canonical,
      hasTitle: !!title,
      isHttps: targetUrl.startsWith('https'),
      wordCount,
      noscriptWords,
      auditScope: site ? siteScopeLine(site.scope) : auditScopeLine(targetUrl),
      hasAuthorSignal: /author|byline|written by/i.test(html),
      pagePublished,
      pageModified,
      localBusiness,
      keyLinks: extractKeyLinks(html, targetUrl),
      headingSkips: headingSkips.length,
      unnamedButtons: controlNames.buttons,
      unnamedLinks: controlNames.links,
      unnamedControlExamples: controlNames.examples ?? [],
    };

    // No robots.txt means no restrictions.
    const crawlerAccess: Record<string, CrawlerAccess> = robotsTxt
      ? parseRobots(robotsTxt)
      : Object.fromEntries(AI_CRAWLERS.map(c => [c, 'allowed' as CrawlerAccess]));

    // Compute scores
    const contentScore   = scoreContent(findings);
    const technicalScore = scoreTechnical(findings, rendering, security);
    const schemaScore    = scoreSchema(schemaTypes, localBusiness);
    const crawlerScore   = scoreCrawlers(crawlerAccess, llms);
    const freshnessScore = scoreFreshness(pageModified, pagePublished);
    const overall        = overallScore(citability.reliable ? citability.score : null, contentScore, technicalScore, schemaScore, crawlerScore, freshnessScore);

    const recommendations = [
      ...buildRecommendations(findings, schemaTypes, crawlerAccess, llms, rendering, security, citability, localBusiness, freshnessScore, pageModified, aiCatalog, headingSkips, controlNames, uaProbe, targetUrl),
      // Schema depth and robots directives (no score weight): site mode reports them over every sampled page.
      ...(site ? site.recommendations : pageSignalRecommendations([{ url: targetUrl, signals: pageSignals(html, pageRes.value.headers.get('x-robots-tag')) }], false)),
    ];
    // Site mode: the scores above are the home page's and the site files' (site score = home page score); the
    // sampled pages add findings and recommendations, never a score.
    const siteFindings = site
      ? { scope: site.scope, pages: site.pages, sections: site.sections, redirects: site.redirects, siteSummary: site.summary, canonicalOrigin: site.canonicalOrigin }
      : {};

    // AI citability is BYOK-only — no platform ANTHROPIC_API_KEY fallback (consistent
    // with ai-assistant). A site without a company key still gets the full non-AI audit;
    // citabilityAnalysis just stays null. The rest of the pipeline never depends on it.
    let anthropicKey: string | null = null;
    let aiModel = 'claude-haiku-4-5-20251001';
    // sites has no company_id column: the owner's user id is the company id (companies.id).
    const { data: siteRow } = await supabase.from('sites').select('company_id:user_id').eq('id', siteId).maybeSingle();
    const companyId = siteRow?.company_id ?? null;
    if (companyId) {
      const co = await loadAnthropicKey(supabase, companyId);
      anthropicKey = co.key;
      if (co.aiModel) aiModel = co.aiModel;
    }

    // Enforce the company's monthly cost cap before spending on the paid call. Fails closed: an RPC
    // error means no AI call. Every outcome is reported in the response as `ai`, never swallowed.
    let citabilityAnalysis: string | null = null;
    let ai: { status: 'ok' | 'no_key' | 'budget_reached' | 'budget_check_failed' | 'dropped' | 'error'; error?: string; factIds?: string[]; removedUrls?: string[] } =
      { status: 'no_key' };
    if (anthropicKey && companyId) {
      const budget = await checkAiBudget(supabase, companyId);
      if (!budget.ok) {
        ai = { status: budget.reason, error: budget.message };
      } else {
        const usage = { input: 0, output: 0 };
        try {
          const out = await analyzeCitability({
            url: targetUrl, title, h1s, h2s, metaDescription, wordCount, schemaTypes, citability,
            scores: { overall, content: contentScore, technical: technicalScore, schema: schemaScore, crawlers: crawlerScore, freshness: freshnessScore },
          }, anthropicKey, aiModel, usage);
          if ('dropped' in out) {
            ai = { status: 'dropped', error: 'The AI note was dropped because it stated figures that are not in the audit.' };
            console.warn('geo-analyze AI note dropped', out.dropped);
          } else {
            citabilityAnalysis = out.text;
            ai = { status: 'ok', factIds: out.factIds, removedUrls: out.removedUrls };
          }
        } catch (e) {
          ai = { status: 'error', error: e instanceof Error ? e.message : 'AI analysis failed' };
          console.error('geo-analyze AI error', e);
        }
        await recordAiUsage(supabase, {
          companyId, siteId, fn: 'geo-analyze', model: aiModel, inputTokens: usage.input, outputTokens: usage.output,
        });
      }
    }

    // Persist audit
    const { data: audit, error: insertError } = await supabase
      .from('geo_audits')
      .insert({
        site_id: siteId,
        url: targetUrl,
        overall_score: overall,
        content_score: contentScore,
        technical_score: technicalScore,
        schema_score: schemaScore,
        crawler_score: crawlerScore,
        freshness_score: freshnessScore,
        page_last_modified: pageModified ?? null,
        findings: { ...findings, rendering, security, llms, aiCatalog, uaProbe, ...siteFindings },
        recommendations,
        citability_score: citability.score,
        citability_details: citability,
        score_version: SCORE_VERSION,
        schema_types: schemaTypes,
        crawler_access: crawlerAccess,
        has_llms_txt: hasLlmsTxt,
        citability_analysis: citabilityAnalysis,
        audit_duration_ms: Date.now() - startMs,
      })
      .select()
      .single();

    if (insertError) throw insertError;

    return new Response(JSON.stringify({ success: true, audit, ai }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (err) {
    console.error('geo-analyze error:', err);
    return new Response(JSON.stringify({ success: false, error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
