// Fix brief: turns a stored geo_audits row into a Markdown instruction for the audited site's developers
// or their coding assistant. Pure and deterministic: no fetch, no LLM. Every task carries the audit's own
// evidence, the change and a check the developer can run. Drafts (llms.txt, JSON-LD, meta tags) are built
// only from the page's own HTML; anything the audit cannot know is a `TODO: verify` placeholder, never a
// guessed value. Copy promises a better audit result, never citations.
// Used by the AI Visibility tab (Copy fix brief / Download .md). Older audits (no rec keys, no keyLinks,
// no citability language) still produce a brief: keys are inferred from the issue text.

import { auditScopeLine, LIGHTHOUSE_WIDTHS, lighthouseCommands } from './site-checks.ts';
import { MIN_PASSAGE_WORDS, type PassageSignals } from './citability.ts';
import { ardDraft } from './ard.ts';
import {
  hostForwarding, hostForwardingStep, htaccessRedirectRule, isSiteScope, NOT_AUDITED_LABEL, redirectEvidence,
  REDIRECT_HOSTING_NOTE, type RedirectOrigin, siteScopeLine,
} from './site-report.ts';

export interface FixBriefRecommendation {
  key?: string;
  priority: string;
  category: string;
  issue: string;
  fix: string;
  /** Site mode: the section a section_* item is about. */
  section?: string;
  /** Site mode: the sampled pages (or redirected URLs) behind the item. */
  urls?: string[];
}

interface BriefPassage {
  heading: string;
  wordCount: number;
  total: number;
  grade: string;
  preview: string;
  breakdown?: {
    answerBlockQuality: number;
    selfContainment: number;
    structuralReadability: number;
    statisticalDensity: number;
    uniquenessSignals: number;
  };
  signals?: PassageSignals;
}

export interface FixBriefAudit {
  url: string;
  created_at: string;
  score_version?: number | null;
  overall_score: number;
  content_score: number;
  technical_score: number;
  schema_score: number;
  crawler_score: number;
  freshness_score: number;
  citability_score: number | null;
  citability_details: {
    passages?: number;
    optimalLengthPassages?: number;
    bottom?: BriefPassage[];
    language?: 'en' | 'sv' | 'other';
    reliable?: boolean;
  } | null;
  findings: Record<string, unknown>;
  recommendations: FixBriefRecommendation[];
  schema_types: string[];
  crawler_access: Record<string, string>;
}

export const FIX_BRIEF_DISCLAIMER =
  'CortIQ\'s technical audit of one page\'s raw HTML, robots.txt and llms.txt. The changes improve what this audit ' +
  'measures; they do not guarantee that any AI system will crawl, quote or cite the site.';

export const FIX_BRIEF_SITE_DISCLAIMER =
  'CortIQ\'s technical audit of a sample of pages (raw HTML), robots.txt and llms.txt. Pages not sampled were not ' +
  'checked and figures for them are estimates. The changes improve what this audit measures; they do not guarantee ' +
  'that any AI system will crawl, quote or cite the site.';

const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };

// Audits from before rec keys (score v2) are matched on their fixed issue wording.
const LEGACY_KEYS: Array<[RegExp, string]> = [
  [/^No llms\.txt file found/, 'llms_missing'],
  [/^llms\.txt structure/, 'llms_structure'],
  [/^Content is rendered by JavaScript only|^Content needs JavaScript/, 'rendering_js_only'],
  [/^Little text in the raw HTML|^Little text without JavaScript/, 'rendering_partly'],
  [/^No quotable text passages/, 'citability_none'],
  [/^Low passage citability/, 'citability_low'],
  [/^Missing security headers/, 'security_headers'],
  [/^Missing H1 heading/, 'h1_missing'],
  [/^Meta description/, 'meta_description'],
  [/^Thin content/, 'thin_content'],
  [/^No schema\.org markup found/, 'schema_missing'],
  [/^Schema lacks content or product type|^Schema does not describe the site/, 'schema_no_content_type'],
  [/^Missing canonical tag/, 'canonical_missing'],
  [/^Incomplete Open Graph tags/, 'open_graph'],
  [/^Few subheadings/, 'few_subheadings'],
  [/blocked in robots\.txt$/, 'crawlers_blocked'],
  [/^No date signal found/, 'freshness_no_date'],
  [/^Content not updated/, 'freshness_old'],
  [/^LocalBusiness schema missing/, 'local_business'],
];

export function recKey(rec: FixBriefRecommendation): string {
  if (rec.key) return rec.key;
  return LEGACY_KEYS.find(([re]) => re.test(rec.issue))?.[1] ?? 'other';
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// How the developer checks the change, per check key. `{url}` and `{origin}` are filled in.
const VERIFY: Record<string, string> = {
  llms_missing: 'Run `curl -sI {origin}/llms.txt`: status 200 and a `text/plain` or `text/markdown` content type (not `text/html`). The file starts with `# `.',
  llms_structure: 'Open {origin}/llms.txt: one `# ` heading, a `> ` summary line, and `## ` sections with `- [Name](url)` links.',
  rendering_js_only: 'Run `curl -s {url}` (or View source, not DevTools): the main text is in the HTML response.',
  rendering_partly: 'Run `curl -s {url}` (or View source, not DevTools): the main text is in the HTML response.',
  citability_none: 'Re-run the CortIQ AI Visibility audit: the passage count is above 0.',
  citability_low: 'Re-run the CortIQ AI Visibility audit and compare the passage scores.',
  citability_unsupported_language: 'Read the key sections against the checklist in the change; the audit does not score this language.',
  security_headers: 'Run `curl -sI {url}` and look for the listed headers.',
  h1_missing: 'View source: exactly one `<h1>` with the page topic.',
  meta_description: 'View source: `<meta name="description" content="…">` with 120–160 characters.',
  thin_content: 'Read the page as a first-time visitor: it says what is offered and for whom, how it works, and what the claims rest on. Re-run the CortIQ AI Visibility audit to compare.',
  schema_missing: 'Paste the page URL into https://validator.schema.org/ — no errors, and the types appear.',
  schema_no_content_type: 'Paste the page URL into https://validator.schema.org/ — the new type appears without errors.',
  canonical_missing: 'View source: one `<link rel="canonical" href="…">` pointing to the preferred URL.',
  open_graph: 'View source: `og:title`, `og:description` and `og:image` meta tags are present.',
  few_subheadings: 'View source: at least two `<h2>` headings.',
  crawlers_blocked: 'Run `curl -s {origin}/robots.txt` and check the groups for the named crawlers.',
  ua_probe_blocked: 'Run `curl -s -o /dev/null -w "%{http_code}" -A "GPTBot/1.3" {url}` with each named bot in place of GPTBot: 200 after the change. Then check your CDN security events for requests from the real bot (Cloudflare: Security → Events, filtered on the user agent); a request from CortIQ servers is not the real bot.',
  freshness_no_date: 'Paste the page URL into https://validator.schema.org/ — `dateModified` is shown.',
  freshness_old: 'Paste the page URL into https://validator.schema.org/ — `dateModified` shows the update date.',
  local_business: 'Paste the page URL into https://validator.schema.org/ — the LocalBusiness fields are filled in.',
  html_lang_mismatch: 'View source: the `<html>` tag has the right `lang` value.',
  html_lang_missing: 'View source: the `<html>` tag has a `lang` attribute.',
  ai_catalog_missing: 'Run `curl -sI {origin}/.well-known/ard.json`: status 200 and `application/json` (not `text/html`). Then `{lighthouseAgentic}`: Agentic Browsing → "ard-schema" passes (Lighthouse 13.5+).',
  heading_order: 'Run `curl -s {url}` and list the `<h1>`–`<h6>` tags in order: no level is skipped going down. Then `{lighthouseMobile}` (mobile, {mobileWidth} px) and `{lighthouseDesktop}` (desktop, {desktopWidth} px): Accessibility → "Heading elements appear in a sequentially-descending order" passes in both.',
  control_names: 'The audit reads the HTML response, which is the same at every screen width, so it also counts controls shown only in the mobile menu or only on desktop. Lighthouse tests one width per run; run both:\n  - Mobile (default, emulated {mobileWidth} px wide): `{lighthouseMobile}`\n  - Desktop ({desktopWidth} px wide): `{lighthouseDesktop}`\n  In both: Accessibility → "Buttons have an accessible name" and "Links have a discernible name" pass, and Agentic Browsing no longer reports an ill-formed accessibility tree.',
  section_thin: 'Run `curl -s` on the listed pages: the text that answers the page\'s question is in the HTML response. Re-run the CortIQ AI Visibility audit: the section\'s thin count drops.',
  section_template_text: 'Compare two of the listed pages side by side: each has text that is only about that page. Re-run the CortIQ AI Visibility audit: the section is no longer flagged.',
  section_stub_pages: 'Open the listed pages: each has body text under the heading, or is left out of the sitemap if it should not be indexed.',
  redirect_drops_path: 'Run `curl -sI` on the old host with a path and a query string (for example `/llms.txt?x=1`): the `Location` header ends with the same path and query string on the canonical host, then 200.',
  robots_noindex: 'Run `curl -sI {url}` (no `X-Robots-Tag: noindex`) and View source (no `noindex` in `<meta name="robots">` or `<meta name="googlebot">`). Then Search Console → URL Inspection: "Indexing allowed? Yes".',
  robots_nosnippet: 'Run `curl -sI {url}` and View source: no `nosnippet` or `max-snippet:0` in the X-Robots-Tag header or the robots meta tags.',
  robots_noai: 'Run `curl -sI {url}` and View source: `noai`/`noimageai` are gone, or stay on purpose. Run `curl -s {origin}/robots.txt` to check the training crawler groups.',
  schema_same_as: 'Paste the page URL into https://validator.schema.org/ — the Organization node lists sameAs URLs, and each opens a profile about the organisation.',
  schema_author_missing: 'Paste the page URL into https://validator.schema.org/ — the Article node has an author with a name.',
  schema_author_org: 'Paste the page URL into https://validator.schema.org/ — the author is a Person (or the organisation, on purpose) and the organisation is the publisher.',
  schema_rich_result_limited: 'No check needed if the page really is a FAQ or a guide. Otherwise paste the URL into https://validator.schema.org/ — the FAQPage/HowTo node is gone.',
  schema_offer_missing: 'Paste the page URL into https://search.google.com/test/rich-results — the Product or Service with its offers is detected without errors, and the prices match the page.',
  sitemap_not_in_robots: 'Run `curl -s {origin}/robots.txt`: a `Sitemap:` line with the full sitemap URL, which opens with status 200.',
  sitemap_lastmod_identical: 'Open the sitemap: lastmod differs between pages and matches when each page last changed (spot-check two pages you know).',
  ai_catalog_invalid: 'Run `curl -s {origin}/.well-known/ard.json | python -m json.tool`: no error, and every entry has `identifier` (urn:air:…), `displayName`, `type`, `url` or `data`, and 2–5 `representativeQueries`. Then `{lighthouseAgentic}`: "ard-schema" passes.',
};

function llmsDraft(audit: FixBriefAudit, origin: string): string {
  const f = audit.findings ?? {};
  const title = str(f.title) || 'TODO: verify site name';
  const summary = str(f.metaDescription) || 'TODO: verify one-sentence summary of what the site offers';
  const links = Array.isArray(f.keyLinks) ? (f.keyLinks as Array<{ text: string; url: string }>) : [];
  const lines = links.length
    ? links.map((l) => `- [${l.text}](${l.url}): TODO: verify one-line description`)
    : [`- [TODO: page name](${origin}/TODO-path): TODO: verify one-line description`];
  return [
    `# ${title}`,
    '',
    `> ${summary}`,
    '',
    '## Key pages',
    '',
    ...lines,
    '',
  ].join('\n');
}

function jsonLdDraft(audit: FixBriefAudit, origin: string): string {
  const f = audit.findings ?? {};
  const name = str(f.title) || 'TODO: verify name';
  const description = str(f.metaDescription) || 'TODO: verify description';
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${origin}/#organization`,
        name: 'TODO: verify legal or brand name',
        url: `${origin}/`,
        logo: `TODO: verify absolute URL of the logo`,
        sameAs: ['TODO: verify profile URLs (LinkedIn, etc.) or remove'],
      },
      {
        '@type': 'WebSite',
        '@id': `${origin}/#website`,
        url: `${origin}/`,
        name: 'TODO: verify site name',
        publisher: { '@id': `${origin}/#organization` },
      },
      {
        '@type': 'WebPage',
        '@id': `${audit.url}#webpage`,
        url: audit.url,
        name,
        description,
        isPartOf: { '@id': `${origin}/#website` },
        dateModified: 'TODO: verify ISO date of the last real content change',
      },
    ],
  };
  return `<script type="application/ld+json">\n${JSON.stringify(graph, null, 2)}\n</script>`;
}

/** The check for host forwarding: the path survives and the answer comes from the site's own web server. */
function hostForwardingVerify(c: RedirectOrigin, canonical: string): string {
  const u = new URL(c.requested);
  const path = u.pathname === '/' ? '/llms.txt' : u.pathname;
  const marker = c.missingHeaders?.[0];
  return `Run \`curl -sI "${u.origin}${path}?x=1"\`: \`Location: ${canonical}${path}?x=1\`` +
    (marker ? `, and the response carries \`${marker}\`, a header the site itself sends: it shows the request reached the web server.` : '.') +
    ' Then the new location answers 200.';
}

function draftFor(key: string, audit: FixBriefAudit, origin: string): string | null {
  const lang = audit.citability_details?.language;
  switch (key) {
    case 'llms_missing':
      return `Draft for \`/llms.txt\` (links taken from the page's navigation; keep only the pages that matter):\n\n\`\`\`markdown\n${llmsDraft(audit, origin)}\`\`\``;
    case 'schema_missing':
      return `Draft JSON-LD for the page \`<head>\`. Replace every \`TODO: verify\` value or remove the property; never publish a placeholder:\n\n\`\`\`html\n${jsonLdDraft(audit, origin)}\n\`\`\``;
    case 'ai_catalog_missing':
    case 'ai_catalog_invalid': {
      const llms = audit.findings?.llms as { agentResources?: string[] } | undefined;
      const resources = Array.isArray(llms?.agentResources) ? llms!.agentResources! : [];
      const from = resources.length ? 'Entries taken from the API/MCP lines in llms.txt' : 'One placeholder entry';
      return `Draft for \`/.well-known/ard.json\` (${from}; replace every \`TODO: verify\` value, add one entry per API or MCP server, serve with \`Content-Type: application/json\`):\n\n\`\`\`json\n${ardDraft(origin, resources)}\n\`\`\``;
    }
    case 'meta_description':
      return '```html\n<meta name="description" content="TODO: verify — 120–160 characters saying what the page offers and for whom">\n```';
    case 'redirect_drops_path': {
      const canonical = str(audit.findings?.canonicalOrigin) || origin;
      const rule = `\`\`\`apache\n${htaccessRedirectRule(canonical)}\n\`\`\``;
      const fwd = hostForwarding(audit.findings?.redirects);
      if (fwd) {
        return `The redirect is likely made before the web server (host or registrar forwarding): ${redirectEvidence(fwd)}. ` +
          `A rule in \`.htaccess\` alone does not change it.\n\n` +
          `1. ${hostForwardingStep(fwd, canonical)}\n` +
          `2. Then make sure the site root's \`.htaccess\` (Apache) has this rule, which keeps the path and query string. ` +
          `If it is already there, step 1 is all that is needed:\n\n${rule}`;
      }
      return `\`.htaccess\` rule for the site root (Apache):\n\n${rule}\n\n${REDIRECT_HOSTING_NOTE}`;
    }
    case 'html_lang_mismatch':
    case 'html_lang_missing':
      return lang && lang !== 'other' ? `\`\`\`html\n<html lang="${lang}">\n\`\`\`` : null;
    default:
      return null;
  }
}

const DIMENSIONS = [
  ['answerBlockQuality', 30],
  ['selfContainment', 25],
  ['structuralReadability', 20],
  ['statisticalDensity', 15],
  ['uniquenessSignals', 10],
] as const;

function passageHints(p: BriefPassage, lang: 'en' | 'sv'): string[] {
  const sv = lang === 'sv';
  const hint: Record<(typeof DIMENSIONS)[number][0], string> = {
    answerBlockQuality: `Open with a direct answer (${sv ? '"X är …", "X innebär …"' : '"X is …", "X means …"'}) and name a source (${sv ? '"enligt …"' : '"according to …"'}).`,
    selfContainment: `Aim for 134–167 words (now ${p.wordCount}) and replace words that point outside the passage (${sv ? '"detta", "den", "de"' : '"this", "it", "they"'}) with the noun.`,
    structuralReadability: 'Use sentences of 10–20 words, and a list or numbered steps where it fits.',
    statisticalDensity: `Add concrete figures with units (${sv ? '"42 %", "1 200 kunder", "3 500 kr"' : '"42%", "1,200 customers", "$3,500"'}) and a named source with a year — real figures only.`,
    uniquenessSignals: `Add first-hand evidence (${sv ? '"vi mätte …", "till exempel …"' : '"we measured …", "for example …"'}) — only what is true.`,
  };
  if (p.signals) return signalHints(p, p.signals, sv);
  if (!p.breakdown) return [hint.answerBlockQuality, hint.selfContainment];
  return DIMENSIONS.filter(([k, max]) => p.breakdown![k] < max / 2).map(([k]) => hint[k]);
}

const yesNo = (b: boolean) => (b ? 'yes' : 'no');

/** One line with what the audit counted in the passage (score v6+). */
export function signalLine(s: PassageSignals): string {
  const refs = s.backRefs.length ? s.backRefs.map((r) => `"${r.word}" ×${r.count}`).join(', ') : 'none';
  return [
    `Long sentences (over 25 words): ${s.longSentenceCount} of ${s.sentences}`,
    `Direct answer: ${yesNo(s.directAnswer)}`,
    `Figures: ${s.figures}`,
    `Named sources: ${s.namedSources.length ? s.namedSources.join(', ') : (s.sourcePhrase ? 'source phrase, no name the audit knows' : 'none')}`,
    `Back-references: ${refs}`,
  ].join(' · ');
}

// Advice only for what this passage lacks, with its own values: a passage that already meets a
// requirement never gets the advice for it, so two passages rarely get the same list.
function signalHints(p: BriefPassage, s: PassageSignals, sv: boolean): string[] {
  const out: string[] = [];
  if (!s.directAnswer) {
    out.push(`Open with a direct answer to the heading in the first sentence (${sv ? '"X är …", "X innebär …"' : '"X is …", "X means …"'}); the first 60 words have none now.`);
  }
  if (s.longSentenceCount) {
    const examples = s.longSentences.map((l) => `"${l.start}" (${l.words} words)`).join('; ');
    out.push(`Split ${s.longSentenceCount === 1 ? 'the sentence' : `the ${s.longSentenceCount} sentences`} over 25 words: ${examples}.`);
  }
  if (s.backRefShare >= s.backRefLimit && s.backRefs.length) {
    out.push(`Replace words that point outside the passage with the noun they stand for: ${s.backRefs.map((r) => `"${r.word}" ×${r.count}`).join(', ')}.`);
  }
  if (p.wordCount < 100 || p.wordCount > 200) {
    out.push(`Aim for 134–167 words (now ${p.wordCount}) so the passage can be quoted on its own.`);
  }
  if (s.figures === 0) {
    out.push(`Add a concrete figure with a unit (${sv ? '"42 %", "1 200 kunder"' : '"42%", "1,200 customers"'}) where the site has one — real figures only.`);
  }
  if (!s.namedSources.length && !s.sourcePhrase) {
    out.push(`Name the source of the claims (${sv ? '"enligt SCB 2025"' : '"according to Eurostat, 2025"'}), or the site's own data — only what is true.`);
  }
  if (!s.example && !s.firstHand) {
    out.push(`Add first-hand evidence or an example (${sv ? '"vi mätte …", "till exempel …"' : '"we measured …", "for example …"'}) — only what is true.`);
  }
  if (!out.length) out.push('Meets every signal this audit gives advice on; the score is held back by sentence rhythm or structure (lists, steps), not by missing content.');
  return out;
}

/** Fewer passages than this: the brief says the page has few real passages instead of tuning them. */
const FEW_PASSAGES = 3;

function citabilitySection(audit: FixBriefAudit): string[] {
  const d = audit.citability_details;
  if (!d) return [];
  const lang = d.language ?? 'en';
  if (lang === 'other' || d.reliable === false) return [];
  // Score model v7 and older stored blocks of 20+ words as passages: cards and hero text are left out here too.
  const real = (d.bottom ?? []).filter((p) => p.wordCount >= MIN_PASSAGE_WORDS);
  // Only a v8 passage count means sections of MIN_PASSAGE_WORDS+; older counts include the short blocks.
  const count = d.passages ?? 0;
  const few = (audit.score_version ?? 1) >= 8 && count < FEW_PASSAGES;
  const weak = few ? [] : real.filter((p) => p.total < 65).slice(0, 5);
  if (few) {
    return [
      '## Few real passages',
      '',
      `The page has ${count === 0 ? 'no text section' : count === 1 ? 'one text section' : `${count} text sections`} of ${MIN_PASSAGE_WORDS} words or more under a heading. Cards, feature boxes and hero text are shorter and are not scored as passages, so the citability score rests on ${count === 0 ? 'nothing' : 'very little'}. If this page should be quoted by AI answers, give the key questions a section of a few paragraphs each under a clear heading, built from facts the site owner can confirm. Do not pad short boxes.`,
      '',
    ];
  }
  if (!weak.length) return [];
  const out = [
    '## Passages to rewrite',
    '',
    `The weakest sections by passage citability (${lang === 'sv' ? 'Swedish' : 'English'} patterns), sections of ${MIN_PASSAGE_WORDS}+ words only. Rewrite the text, keep the facts: do not add figures, sources or claims the site owner has not confirmed.`,
    '',
  ];
  weak.forEach((p, i) => {
    out.push(`### ${i + 1}. "${p.heading}" — ${p.total}/100 (${p.grade}), ${p.wordCount} words in this passage`, '');
    out.push(`Starts with: > ${p.preview}`, '');
    if (p.signals) out.push(`Measured: ${signalLine(p.signals)}`, '');
    for (const h of passageHints(p, lang)) out.push(`- ${h}`);
    out.push('');
  });
  return out;
}

export function buildFixBrief(audit: FixBriefAudit): string {
  const origin = new URL(audit.url).origin;
  const date = audit.created_at.slice(0, 10);
  const recs = [...(audit.recommendations ?? [])]
    .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3));
  const cit = audit.citability_details;
  const citUnscored = cit?.reliable === false;
  const scope = isSiteScope(audit.findings?.scope) ? audit.findings.scope : null;

  const out: string[] = [
    `# AI visibility fix brief: ${audit.url}`,
    '',
    `From the CortIQ AI Visibility audit of ${audit.url} on ${date} (score model v${audit.score_version ?? 1}). GEO score ${audit.overall_score}/100.`,
    '',
    `**${scope ? siteScopeLine(scope) : auditScopeLine(audit.url)}**`,
    '',
    'Hand this file to the developers of the site or to their coding assistant. Each task lists what the audit found, what to change and how to check the change.',
    '',
    '## Rules for whoever makes the changes',
    '',
    '- Change only what a task asks for, on the page and files named.',
    '- Never invent facts, figures, dates, prices, names or contact details. Every `TODO: verify` value comes from the site owner; if nobody can confirm it, leave the property out.',
    '- Drafts below are built from the audited page\'s own HTML and are starting points, not finished copy.',
    '- After the changes, re-run the audit in CortIQ to compare.',
    '',
    '## Scores',
    '',
    '| Area | Score |',
    '|---|---|',
    `| Citability | ${citUnscored || audit.citability_score == null ? 'not scored' : `${audit.citability_score}/100`} |`,
    `| Content | ${audit.content_score}/100 |`,
    `| Technical | ${audit.technical_score}/100 |`,
    `| Schema | ${audit.schema_score}/100 |`,
    `| AI access | ${audit.crawler_score}/100 |`,
    `| Freshness | ${audit.freshness_score}/100 |`,
    '',
  ];
  if ((audit.score_version ?? 1) < 3) {
    out.push('> This audit uses an older score model: citability was scored with English patterns only. Re-run the audit for a language-aware score.', '');
  } else if ((audit.score_version ?? 1) < 8) {
    out.push(`> Score model v${audit.score_version} scored text blocks of 20+ words, cards and hero text included, as passages, and sampled site sections differently. Its scores are not directly comparable with v8: re-run the audit before comparing.`, '');
  }

  if (scope) {
    out.push('## Pages audited', '', 'Site score = home page score. Page checks ran on these sampled pages:', '');
    for (const u of scope.audited) out.push(`- ${u}`);
    for (const n of scope.notAudited) out.push(`- ${n.url} — ${NOT_AUDITED_LABEL[n.reason] ?? 'not audited'}`);
    out.push('');
  }

  const lh = lighthouseCommands(audit.url);
  out.push('## Tasks', '');
  if (!recs.length) out.push('The audit found nothing to fix on this page.', '');
  recs.forEach((rec, i) => {
    const key = recKey(rec);
    const fwd = key === 'redirect_drops_path' ? hostForwarding(audit.findings?.redirects) : null;
    const verify = fwd ? hostForwardingVerify(fwd, str(audit.findings?.canonicalOrigin) || origin) : (VERIFY[key] ?? 'Re-run the CortIQ AI Visibility audit: the issue is gone.')
      .replace(/{lighthouseMobile}/g, () => lh.mobile).replace(/{lighthouseDesktop}/g, () => lh.desktop)
      .replace(/{lighthouseAgentic}/g, () => lighthouseCommands(audit.url, 'agentic-browsing').mobile)
      .replace(/{mobileWidth}/g, String(LIGHTHOUSE_WIDTHS.mobile)).replace(/{desktopWidth}/g, String(LIGHTHOUSE_WIDTHS.desktop))
      .replace(/{url}/g, () => audit.url).replace(/{origin}/g, () => origin);
    out.push(
      `### ${i + 1}. [${rec.priority.toUpperCase()}] ${rec.issue}`,
      '',
      `- **Area:** ${rec.category}`,
      `- **Found:** ${rec.issue}`,
      `- **Change:** ${rec.fix}`,
      `- **Check:** ${verify}`,
      '',
    );
    if (rec.urls?.length) {
      out.push(rec.section ? `Sampled pages in ${rec.section}:` : 'URLs:', '', ...rec.urls.map((u) => `- ${u}`), '');
    }
    const draft = draftFor(key, audit, origin);
    if (draft) out.push(draft, '');
  });

  out.push(...citabilitySection(audit));

  out.push(
    '## Not measured by this audit',
    '',
    'The audit reads raw HTML. Agents that browse use the rendered page, at one screen width per run: run Lighthouse on the page for both and fix what it lists (names on buttons and form fields, layout shift, llms.txt, the ARD manifest at `/.well-known/ard.json`, older location `/.well-known/ai-catalog.json`).',
    '',
    `- Mobile (default, emulated ${LIGHTHOUSE_WIDTHS.mobile} px wide): \`${lh.mobile}\``,
    `- Desktop (${LIGHTHOUSE_WIDTHS.desktop} px wide): \`${lh.desktop}\``,
    '',
    '---',
    '',
    `_${scope ? FIX_BRIEF_SITE_DISCLAIMER : FIX_BRIEF_DISCLAIMER}_`,
    '',
  );
  return out.join('\n');
}
