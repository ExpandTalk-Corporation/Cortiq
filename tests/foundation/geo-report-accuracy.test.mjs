// AI Visibility report accuracy: one page word count, no "JavaScript only" claim when the HTML carries
// text (noscript included), JSON-LD types from @graph and @type arrays, schema advice by page type,
// and a scope line saying one URL was audited. All pages here are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countRawWords, checkRendering, rawWordsPhrase, schemaRecommendation, isHomePage, auditScopeLine, JS_ONLY_MAX_WORDS,
} from '../../supabase/functions/_shared/geo/site-checks.ts';
import { extractSchemaTypes, jsonLdNodes } from '../../supabase/functions/_shared/geo/json-ld.ts';
import { buildFixBrief, recKey } from '../../supabase/functions/_shared/geo/fix-brief.ts';

const words = (n, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

test('one word count: short words count, head/script/style/comments do not, noscript does', () => {
  const html = `<html><head><title>Ignored title here</title><style>.a{}</style></head><body>
    <!-- a comment with words -->
    <p>An AI is a tool &amp; so on.</p>
    <script>var not = "words";</script>
    <noscript><p>${words(30, 'fallback')}</p></noscript>
  </body></html>`;
  const c = countRawWords(html);
  // "An AI is a tool so on." = 7 tokens with letters ("&amp;" is not a word); short words count.
  assert.equal(c.noscriptWords, 30);
  assert.equal(c.words, 37);
  assert.equal(checkRendering(html).textWords, c.words, 'rendering uses the same count');
  assert.equal(checkRendering(html).noscriptWords, 30);
});

test('geo-analyze has no second word counter', () => {
  const src = readFileSync('supabase/functions/geo-analyze/index.ts', 'utf8');
  assert.doesNotMatch(src, /approximateWordCount|w\.length > 2/);
  assert.match(src, /countRawWords\(html\)/);
  assert.doesNotMatch(src, /rendered by JavaScript only/, 'the old claim is gone');
});

test('an app shell with a noscript fallback is never "javascript-only"', () => {
  const shell = (inner) => `<html><head><title>App</title></head><body><div id="root"></div>${inner}<script src="/a.js"></script></body></html>`;
  assert.equal(checkRendering(shell('')).verdict, 'javascript-only');
  assert.equal(checkRendering(shell('<noscript>You need to enable JavaScript to run this app.</noscript>')).verdict, 'javascript-only');
  const withFallback = checkRendering(shell(`<noscript><h1>Example</h1><p>${words(60)}</p></noscript>`));
  assert.equal(withFallback.verdict, 'partly');
  assert.ok(withFallback.textWords >= JS_ONLY_MAX_WORDS);
  assert.equal(rawWordsPhrase(withFallback), `${withFallback.textWords} words, ${withFallback.noscriptWords} of them in a noscript fallback`);
  assert.equal(rawWordsPhrase({ textWords: 80, noscriptWords: 0 }), '80 words');
});

test('JSON-LD: @graph nodes and @type arrays are read', () => {
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', '@id': 'https://example.com/#website', url: 'https://example.com/' },
      { '@type': ['Organization', 'Corporation'], '@id': 'https://example.com/#org', name: 'Example AB' },
      { '@type': 'WebPage', dateModified: '2026-12-01' },
    ],
  })}</script><script type="application/ld+json">[{"@type":"BreadcrumbList"}]</script><script type="application/ld+json">{broken</script>`;
  assert.deepEqual(extractSchemaTypes(html), ['WebSite', 'Organization', 'Corporation', 'WebPage', 'BreadcrumbList']);
  assert.equal(jsonLdNodes(html).find((n) => n.dateModified)?.dateModified, '2026-12-01');
});

test('JSON-LD: script tag variants are read (attribute order, unquoted type, charset, multi-line, CDATA)', () => {
  const block = (open, json = '{"@type":"WebSite"}') => `${open}\n  ${json}\n</script>`;
  for (const open of [
    '<script type="application/ld+json">',
    '<script id="schema" type=\'application/ld+json\' nonce="abc">',
    '<script type=application/ld+json>',
    '<script type="application/ld+json; charset=utf-8">',
    '<SCRIPT TYPE="Application/LD+JSON">',
  ]) assert.deepEqual(extractSchemaTypes(block(open)), ['WebSite'], open);
  assert.deepEqual(extractSchemaTypes(block('<script type="application/ld+json">', '<![CDATA[{"@type":"Organization"}]]>')), ['Organization']);
  assert.deepEqual(extractSchemaTypes(block('<script data-type="application/ld+json" type="text/plain">')), []);
});

test('schema advice: home page gets WebSite + Organization; WebSite/Organization in @graph is enough there', () => {
  assert.equal(isHomePage('https://example.com/'), true);
  assert.equal(isHomePage('https://example.com'), true);
  assert.equal(isHomePage('https://example.com/index.html'), true);
  assert.equal(isHomePage('https://example.com/pricing/'), false);

  const homeMissing = schemaRecommendation('https://example.com/', []);
  assert.equal(homeMissing.key, 'schema_missing');
  assert.match(homeMissing.fix, /WebSite/);
  assert.match(homeMissing.fix, /SearchAction only if/);
  assert.match(homeMissing.fix, /Organization/);
  assert.doesNotMatch(homeMissing.fix, /Product|SoftwareApplication|FAQPage/);

  const graphTypes = extractSchemaTypes(`<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":"Organization"}]}</script>`);
  assert.equal(schemaRecommendation('https://example.com/', graphTypes), null, 'no content-type nag on a home page with WebSite/Organization');
  assert.equal(schemaRecommendation('https://example.com/', ['BreadcrumbList']).key, 'schema_no_content_type');
});

test('schema advice: other pages pick their own type; FAQPage only with a visible FAQ', () => {
  const missing = schemaRecommendation('https://example.com/guide/', []);
  assert.match(missing.fix, /matches what this page is/);
  assert.match(missing.fix, /Article/);
  assert.match(missing.fix, /FAQPage only when the questions and answers are visible/);
  assert.equal(schemaRecommendation('https://example.com/guide/', ['WebSite', 'Organization']).key, 'schema_no_content_type');
  assert.equal(schemaRecommendation('https://example.com/guide/', ['Article']), null);
});

test('thin content advice has no word target', () => {
  const src = readFileSync('supabase/functions/geo-analyze/index.ts', 'utf8');
  const line = src.split('\n').find((l) => l.includes("key: 'thin_content'"));
  assert.doesNotMatch(line, /at least \d+ words|500/);
  assert.match(line, /do not pad/);
});

const audit = (over = {}) => ({
  url: 'https://example.com/', created_at: '2026-12-22T10:00:00Z', score_version: 5,
  overall_score: 40, content_score: 40, technical_score: 50, schema_score: 0, crawler_score: 80, freshness_score: 0,
  citability_score: null, citability_details: null,
  findings: { title: 'Example', wordCount: 94, noscriptWords: 49 },
  recommendations: [
    { key: 'rendering_partly', priority: 'medium', category: 'Technical', issue: 'Little text without JavaScript (94 words, 49 of them in a noscript fallback)', fix: 'Check.' },
  ],
  schema_types: [], crawler_access: {},
  ...over,
});

test('fix brief and dashboard state the audit scope: one URL', () => {
  const md = buildFixBrief(audit());
  assert.ok(md.includes(auditScopeLine('https://example.com/')));
  assert.match(auditScopeLine('https://example.com/'), /^Scope: one URL audited \(https:\/\/example\.com\/\)/);
  const tab = readFileSync('src/components/dashboard/tabs/AIVisibilityTab.tsx', 'utf8');
  assert.match(tab, /auditScopeLine\(audit\.url\)/);
});

test('fix brief keys: new and old rendering/schema issue texts map to the same keys', () => {
  const k = (issue) => recKey({ priority: 'high', category: 'x', issue, fix: '' });
  assert.equal(k('Content is rendered by JavaScript only (React): 12 words in the raw HTML'), 'rendering_js_only');
  assert.equal(k('Content needs JavaScript (React): 3 words in the HTML response'), 'rendering_js_only');
  assert.equal(k('Little text in the raw HTML (80 words)'), 'rendering_partly');
  assert.equal(k('Little text without JavaScript (94 words, 49 of them in a noscript fallback)'), 'rendering_partly');
  assert.equal(k('Schema does not describe the site or its owner'), 'schema_no_content_type');
  assert.equal(k('Thin content (94 words in the HTML response)'), 'thin_content');
});
