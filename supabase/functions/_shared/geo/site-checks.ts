// Technical GEO checks ported from the GEO audit toolkit (fetch_page.py and the
// geo-crawlers / geo-llmstxt / geo-technical skills), limited to what runs on raw
// HTML and HTTP headers inside an Edge Function (no headless browser).

import { AI_BOT_REGISTRY, ROBOTS_TXT_ONLY_TOKENS, type BotCategory } from '../ai-bot-registry.ts';

// robots.txt product tokens checked: every registry bot (its name is the token it obeys) plus the
// robots.txt-only tokens. Never a separate list; a name with a space (ChatGPT Atlas) is a browser, not a token.
export const AI_CRAWLERS: readonly string[] = [
  ...new Set(AI_BOT_REGISTRY.map((b) => b.name).filter((n) => !/\s/.test(n))),
  ...Object.keys(ROBOTS_TXT_ONLY_TOKENS),
];

// Vendors whose assistants and AI search answer most questions. Their citation and agentic bots are
// the ones that cost visibility when blocked; their training crawlers are shown but never scored.
const ANSWER_VENDORS = ['chatgpt', 'claude', 'perplexity', 'gemini', 'bingbot'];

/** Registry category of a robots token; robots.txt-only tokens are training controls. */
export function crawlerCategory(token: string): BotCategory {
  return AI_BOT_REGISTRY.find((b) => b.name === token)?.category ?? 'training';
}

// Crawlers that feed AI search answers and citations (registry citation + agentic bots of ANSWER_VENDORS).
export const CITATION_CRAWLERS: readonly string[] = AI_BOT_REGISTRY
  .filter((b) => ANSWER_VENDORS.includes(b.type) && b.category !== 'training' && AI_CRAWLERS.includes(b.name))
  .map((b) => b.name);

// Shown in the dashboard: the answer crawlers, the same vendors' training crawlers and the robots-only tokens.
export const KEY_CRAWLERS: readonly string[] = [
  ...CITATION_CRAWLERS,
  ...AI_BOT_REGISTRY.filter((b) => ANSWER_VENDORS.includes(b.type) && b.category === 'training').map((b) => b.name),
  ...Object.keys(ROBOTS_TXT_ONLY_TOKENS),
];

export type CrawlerAccess = 'allowed' | 'blocked';

interface RobotsRule { allow: boolean; pattern: string }

// RFC 9309 2.2.2: '*' matches any characters, a trailing '$' anchors the end; otherwise a prefix match.
function ruleMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${re}${anchored ? '$' : ''}`).test(path);
}

// The most specific (longest) matching rule decides; on a tie Allow wins (RFC 9309 2.2.2).
function pathAllowed(rules: RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!ruleMatches(r.pattern, path)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

// robots.txt per RFC 9309: consecutive User-agent lines form one group, and every group naming the
// crawler's token (case-insensitive) is merged into one rule set; without one, all '*' groups are merged.
// "Can this bot read the site" = both the root and an ordinary page are disallowed for it. Disallowing
// individual paths (/admin, /dashboard) or only the home page ('/$') is normal and counts as allowed.
// Empty Disallow lines carry no rule.
export function parseRobots(robotsTxt: string, tokens: readonly string[] = AI_CRAWLERS): Record<string, CrawlerAccess> {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robotsTxt.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (current && value) current.rules.push({ allow: key === 'allow', pattern: value });
    }
    // Other lines (Sitemap, Crawl-delay, Content-Signal) neither end a group nor carry a rule.
  }
  const rulesFor = (agent: string) => groups.filter((g) => g.agents.includes(agent)).flatMap((g) => g.rules);
  const wildcard = rulesFor('*');
  const result: Record<string, CrawlerAccess> = {};
  for (const bot of tokens) {
    const own = groups.some((g) => g.agents.includes(bot.toLowerCase()));
    const rules = own ? rulesFor(bot.toLowerCase()) : wildcard;
    result[bot] = !pathAllowed(rules, '/') && !pathAllowed(rules, '/cortiq-sample-page') ? 'blocked' : 'allowed';
  }
  return result;
}

export interface LlmsTxtCheck {
  present: boolean;
  hasTitle: boolean;      // starts with "# Name"
  hasSummary: boolean;    // a "> summary" blockquote
  sections: number;       // "## " headings
  links: number;          // markdown links
  fullPresent: boolean;   // /llms-full.txt
  issues: string[];
  /** Lines that point agents to an API, MCP server or OpenAPI spec (URLs or link text, up to five). */
  agentResources?: string[];
}

// An llms.txt line about an API, an MCP server or an OpenAPI/Swagger spec: then an ARD manifest is
// how agents find it, and the audit does not call the manifest optional.
const AGENT_RESOURCE = /(?<![\p{L}])(?:API|APIs|MCP|OpenAPI|Swagger|GraphQL)(?![\p{L}])|openapi\.(?:json|ya?ml)|swagger\.json|\/mcp(?![\p{L}])|mcp-server/u;

export function agentResourceLines(body: string): string[] {
  return body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && AGENT_RESOURCE.test(l)).slice(0, 5)
    .map((l) => l.replace(/^[-*]\s*/, '').slice(0, 200));
}

// Structure from the llms.txt proposal (llmstxt.org): H1 name, blockquote summary,
// H2 sections of markdown link lists.
export function checkLlmsTxt(body: string | null, fullPresent: boolean): LlmsTxtCheck {
  if (body === null) {
    return { present: false, hasTitle: false, hasSummary: false, sections: 0, links: 0, fullPresent, issues: ['No /llms.txt'] };
  }
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hasTitle = /^#\s+\S/.test(lines[0] ?? '');
  const hasSummary = lines.some((l) => l.startsWith('>'));
  const sections = lines.filter((l) => /^##\s+\S/.test(l)).length;
  const links = (body.match(/\[[^\]]+\]\([^)]+\)/g) ?? []).length;
  const issues: string[] = [];
  if (!hasTitle) issues.push('First line is not a "# Site name" heading');
  if (!hasSummary) issues.push('No "> summary" line describing the site');
  if (sections === 0) issues.push('No "## " sections');
  if (links === 0) issues.push('No markdown links to key pages');
  return { present: true, hasTitle, hasSummary, sections, links, fullPresent, issues, agentResources: agentResourceLines(body) };
}

// ── Words in the HTML response ────────────────────────────────────────────────────────────────
// The one page word count the report shows: findings.wordCount, the rendering check, thin content
// and the AI note's facts all use it. Head, script, style, template, SVG and comments are not page
// text. A <noscript> fallback is server-delivered text, so it counts, and is also reported on its
// own. A word is a whitespace-separated token with a letter or digit in it. Citability passages
// count their own words (main content under headings) and are always labelled per passage.

export interface RawWordCount {
  words: number;          // all words in the HTML response, noscript fallback included
  noscriptWords: number;  // the part of `words` inside <noscript>
}

export const countWords = (text: string): number =>
  text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

export const htmlToText = (html: string): string =>
  html.replace(/<[^>]+>/g, ' ').replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ');

export function countRawWords(html: string): RawWordCount {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
    .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, ' ');
  let noscriptWords = 0;
  for (const m of body.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)) noscriptWords += countWords(htmlToText(m[1]));
  return { words: countWords(htmlToText(body)), noscriptWords };
}

export interface RenderingCheck {
  textWords: number;        // countRawWords().words: the same number as findings.wordCount
  noscriptWords?: number;   // the part of textWords in a <noscript> fallback (absent on older audits)
  emptyAppShell: boolean;   // e.g. <div id="root"></div> with little text around it
  framework: string | null;
  verdict: 'server-rendered' | 'partly' | 'javascript-only';
}

// Below this many words an empty app shell delivers nothing worth the name (a stub such as
// "enable JavaScript"). From this count up the verdict is never 'javascript-only'.
export const JS_ONLY_MAX_WORDS = 20;

// AI crawlers mostly do not run JavaScript, so content that only appears after
// hydration is invisible to them. Heuristic on the raw HTML only.
export function checkRendering(html: string): RenderingCheck {
  const { words: textWords, noscriptWords } = countRawWords(html);
  const framework =
    /__NEXT_DATA__|id=["']__next["']/i.test(html) ? 'Next.js' :
    /id=["']__nuxt["']|window\.__NUXT__/i.test(html) ? 'Nuxt' :
    /ng-version=/i.test(html) ? 'Angular' :
    /data-reactroot|id=["']root["']/i.test(html) ? 'React' :
    /id=["']app["']/i.test(html) ? 'Vue or other SPA' : null;
  const emptyAppShell = /<div[^>]+id=["'](?:root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(html);
  const verdict = emptyAppShell && textWords < JS_ONLY_MAX_WORDS ? 'javascript-only' : textWords < 150 ? 'partly' : 'server-rendered';
  return { textWords, noscriptWords, emptyAppShell, framework, verdict };
}

/** "N words, M of them in a noscript fallback": the count both rendering issues show. */
export function rawWordsPhrase(r: Pick<RenderingCheck, 'textWords' | 'noscriptWords'>): string {
  const ns = r.noscriptWords ?? 0;
  return `${r.textWords} words${ns > 0 ? `, ${ns} of them in a noscript fallback` : ''}`;
}

// ── Schema advice by page type ────────────────────────────────────────────────────────────────

// Types that say what a page is. On the home page, a site or organisation type is that answer.
export const CONTENT_SCHEMA_TYPES = [
  'Article', 'NewsArticle', 'BlogPosting', 'FAQPage', 'HowTo', 'Product', 'SoftwareApplication', 'Service',
  'Dataset', 'Event', 'Course', 'Recipe', 'JobPosting', 'AboutPage', 'ContactPage', 'CollectionPage',
];
export const HOME_SCHEMA_TYPES = ['WebSite', 'Organization', 'Corporation', 'LocalBusiness', 'NGO', 'EducationalOrganization', 'GovernmentOrganization'];

export function isHomePage(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/(?:index\.(?:html?|php))?$/i, '') === '';
  } catch {
    return false;
  }
}

const HOME_SCHEMA_FIX =
  'This is the home page: describe the site and who runs it with WebSite (add a SearchAction only if the site has a working search) ' +
  'and Organization (name, url, logo, sameAs profiles). Use only values that are on the site.';
const PAGE_SCHEMA_FIX =
  'Pick the type that matches what this page is: for example Article or BlogPosting for an article, Product for a product page, ' +
  'Service for a service, SoftwareApplication for an app, Dataset for published data, AboutPage or ContactPage for those pages. ' +
  'Use FAQPage only when the questions and answers are visible on the page.';

export interface SchemaRecommendation {
  key: 'schema_missing' | 'schema_no_content_type';
  issue: string;
  fix: string;
}

/** The schema advice for one audited URL, or null when its types already say what the page is. */
export function schemaRecommendation(url: string, types: string[]): SchemaRecommendation | null {
  const home = isHomePage(url);
  const advice = home ? HOME_SCHEMA_FIX : PAGE_SCHEMA_FIX;
  if (types.length === 0) return { key: 'schema_missing', issue: 'No schema.org markup found', fix: `Add JSON-LD. ${advice}` };
  const enough = home ? [...HOME_SCHEMA_TYPES, ...CONTENT_SCHEMA_TYPES] : CONTENT_SCHEMA_TYPES;
  if (types.some((t) => enough.includes(t))) return null;
  return {
    key: 'schema_no_content_type',
    issue: home ? 'Schema does not describe the site or its owner' : 'Schema lacks content or product type',
    fix: `Current types: ${types.join(', ')}. ${advice}`,
  };
}

// ── Audit scope ───────────────────────────────────────────────────────────────────────────────

/** What one audit covers: the page checks read one URL, never the whole site. */
export function auditScopeLine(url: string): string {
  return `Scope: one URL audited (${url}). Page checks cover this URL only; robots.txt, llms.txt and the ARD manifest (/.well-known/ard.json) are site-wide files. Other pages on the site were not checked.`;
}

export interface SecurityHeaders {
  hsts: boolean;
  csp: boolean;
  contentTypeOptions: boolean;
  frameProtection: boolean;
  referrerPolicy: boolean;
}

export function checkSecurityHeaders(headers: Headers): SecurityHeaders {
  const csp = headers.get('content-security-policy') ?? '';
  return {
    hsts: headers.has('strict-transport-security'),
    csp: csp.length > 0,
    contentTypeOptions: (headers.get('x-content-type-options') ?? '').toLowerCase() === 'nosniff',
    frameProtection: headers.has('x-frame-options') || /frame-ancestors/i.test(csp),
    referrerPolicy: headers.has('referrer-policy'),
  };
}

// ── Accessibility tree in the served HTML (Lighthouse Agentic Browsing) ─────────────────────────
// Agents read the accessibility tree: headings give the outline, names say what a control does.
// Only the HTML response is checked; controls added later by JavaScript are not seen, so a clean
// result means "none found in the served HTML", never "none on the page".

// Content that is never part of the rendered tree.
function stripInert(html: string): string {
  return html.replace(/<(script|style|template|noscript|svg)\b[\s\S]*?<\/\1>/gi, (m, tag) =>
    // An inline SVG keeps its <title>: it names an icon-only control.
    tag.toLowerCase() === 'svg' ? (m.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '') : '');
}

export interface HeadingSkip { from: number; to: number; text: string }

/** Heading levels that jump down by more than one (h2 → h4). Going back up (h4 → h2) is fine. */
export function checkHeadingOrder(html: string): HeadingSkip[] {
  const skips: HeadingSkip[] = [];
  let prev = 0;
  for (const m of stripInert(html).matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const level = Number(m[1]);
    if (prev > 0 && level > prev + 1) {
      const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
      skips.push({ from: prev, to: level, text });
    }
    prev = level;
  }
  return skips;
}

export interface ControlNames {
  buttons: number;
  links: number;
  /** Opening tags of the first unnamed controls (class/id/href kept, up to five), to find them in the source. */
  examples?: string[];
}

// The audit reads the HTML response, which is the same at every screen width: a control that only
// shows at one width (a mobile menu button, a desktop icon link) is counted either way. Lighthouse
// tests the rendered page at one width per run, so a finding is checked at both.
export const LIGHTHOUSE_WIDTHS = { mobile: 412, desktop: 1350 } as const;

export function lighthouseCommands(url: string, categories = 'accessibility,agentic-browsing'): { mobile: string; desktop: string } {
  const base = `npx lighthouse ${url} --only-categories=${categories} --view`;
  return { mobile: base, desktop: `${base} --preset=desktop` };
}

function controlExample(openTag: string): string {
  const tag = openTag.match(/^<(\w+)/)?.[1]?.toLowerCase() ?? 'a';
  const keep = ['id', 'class', 'href', 'type'].map((k) => [k, attr(openTag, k)] as const)
    .filter(([, v]) => v !== null && v.trim())
    .map(([k, v]) => `${k}="${v!.trim().slice(0, 80)}"`);
  return `<${tag}${keep.length ? ' ' + keep.join(' ') : ''}>`;
}

const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
};

function hasName(openTag: string, inner: string): boolean {
  if ((attr(openTag, 'aria-label') ?? '').trim()) return true;
  if ((attr(openTag, 'aria-labelledby') ?? '').trim()) return true; // target not resolved: trust it
  if ((attr(openTag, 'title') ?? '').trim()) return true;
  if (inner.replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g, ' ').trim()) return true;
  for (const img of inner.matchAll(/<img\b[^>]*>/gi)) if ((attr(img[0], 'alt') ?? '').trim()) return true;
  return false;
}

const hidden = (openTag: string) =>
  /\shidden(\s|=|>|\/)/i.test(openTag) || (attr(openTag, 'aria-hidden') ?? '').toLowerCase() === 'true';

/** Buttons and links with no accessible name (no text, aria-label, aria-labelledby, title or img alt). */
export function checkControlNames(html: string): ControlNames {
  const doc = stripInert(html);
  let buttons = 0;
  let links = 0;
  const examples: string[] = [];
  const note = (tag: string) => { if (examples.length < 5) examples.push(controlExample(tag)); };
  for (const m of doc.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/gi)) {
    if (!hidden(m[1]) && !hasName(m[1], m[2])) { buttons++; note(m[1]); }
  }
  for (const m of doc.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
    if (attr(m[1], 'href') === null || hidden(m[1])) continue;
    if (!hasName(m[1], m[2])) { links++; note(m[1]); }
  }
  return { buttons, links, examples };
}
