// AI Visibility page signals (spec 2026-12-23-ai-visibility-schema-crawl-delta-design.md): schema depth, robots
// directives and sitemap checks are recommendations without score weight. All sites here are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  schemaSignals, authorKind, priceMentions, parseXRobotsTag, metaRobotsDirectives, robotsSignals, pageSignals,
  pageSignalRecommendations,
} from '../../supabase/functions/_shared/geo/page-signals.ts';
import { sitemapLastmods, sitemapRecommendations, discoverSiteUrls, LASTMOD_MIN_URLS } from '../../supabase/functions/_shared/geo/site-sample.ts';
import { buildFixBrief } from '../../supabase/functions/_shared/geo/fix-brief.ts';

const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const page = (head, body = '<p>Text</p>') => `<html><head>${head}</head><body>${body}</body></html>`;

test('sameAs: an organisation with a name and no sameAs is flagged; one with sameAs is not', () => {
  assert.ok(schemaSignals(page(ld({ '@type': 'Organization', name: 'Example AB', url: 'https://example.com' }))).includes('schema_same_as'));
  assert.ok(!schemaSignals(page(ld({ '@type': 'Organization', name: 'Example AB', sameAs: ['https://www.linkedin.com/company/example'] }))).includes('schema_same_as'));
  // Yoast-style @graph: the full node carries sameAs, a second reference node does not.
  const graph = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': 'https://example.com/#org', name: 'Example AB', sameAs: ['https://www.wikidata.org/wiki/Q1'] },
    { '@type': 'WebSite', '@id': 'https://example.com/#site', publisher: { '@id': 'https://example.com/#org' } },
  ] };
  assert.ok(!schemaSignals(page(ld(graph))).includes('schema_same_as'));
  assert.ok(!schemaSignals(page(ld({ '@type': 'WebSite', name: 'Example' }))).includes('schema_same_as'), 'no organisation node, nothing to say');
});

test('author: missing, organisation-only, person and unresolvable references', () => {
  const nodes = [
    { '@type': 'Person', '@id': '#anna', name: 'Anna' },
    { '@type': 'Organization', '@id': '#org', name: 'Example AB' },
  ];
  assert.equal(authorKind({ '@type': 'Article' }, nodes), 'missing');
  assert.equal(authorKind({ '@type': 'Article', author: { '@id': '#anna' } }, nodes), 'person');
  assert.equal(authorKind({ '@type': 'Article', author: { '@id': '#org' } }, nodes), 'organization');
  assert.equal(authorKind({ '@type': 'Article', author: [{ '@id': '#org' }, { '@type': 'Person', name: 'Bo' }] }, nodes), 'person');
  assert.equal(authorKind({ '@type': 'Article', author: { '@id': 'https://other.example/#x' } }, nodes), 'unknown', 'never reported as missing');
  assert.equal(authorKind({ '@type': 'Article', author: 'Anna' }, nodes), 'unknown');

  assert.ok(schemaSignals(page(ld({ '@type': 'BlogPosting', headline: 'H' }))).includes('schema_author_missing'));
  const orgAuthor = schemaSignals(page(ld({ '@type': 'NewsArticle', headline: 'H', author: { '@type': 'Organization', name: 'Example AB' } })));
  assert.ok(orgAuthor.includes('schema_author_org') && !orgAuthor.includes('schema_author_missing'));
  assert.deepEqual(schemaSignals(page(ld({ '@type': 'Article', author: { '@type': 'Person', name: 'Anna' } }))), []);
});

test('FAQPage/HowTo are a low note; prices without Offer markup only from visible text', () => {
  assert.ok(schemaSignals(page(ld({ '@type': 'FAQPage', mainEntity: [] }))).includes('schema_rich_result_limited'));
  assert.ok(schemaSignals(page(ld({ '@type': ['WebPage', 'HowTo'] }))).includes('schema_rich_result_limited'));

  const pricing = '<h2>Plans</h2><p>Basic 299 kr/mån</p><p>Pro 1 200 SEK per month</p><p>Team €49</p>';
  assert.equal(priceMentions(page('', pricing)), 3);
  assert.ok(schemaSignals(page('', pricing)).includes('schema_offer_missing'));
  assert.ok(!schemaSignals(page(ld({ '@type': 'SoftwareApplication', name: 'X', offers: { '@type': 'Offer', price: '299' } }), pricing)).includes('schema_offer_missing'));
  assert.equal(priceMentions(page('', '<p>Founded 2019, 40 employees and 12 offices.</p><script>var a = "$5"; var b = "$6";</script>')), 0, 'scripts and plain numbers are not prices');
  assert.equal(priceMentions(page('', '<p>The 2023 european rules</p>')), 0);
  assert.ok(!schemaSignals(page('', '<p>A single price: 99 kr</p>')).includes('schema_offer_missing'), 'one mention is not a price list');
});

test('robots: X-Robots-Tag scopes, meta robots and googlebot, noai', () => {
  assert.deepEqual(parseXRobotsTag('googlebot: noindex, nofollow'), [
    { directive: 'noindex', scope: 'googlebot' }, { directive: 'nofollow', scope: 'googlebot' },
  ]);
  assert.deepEqual(parseXRobotsTag('max-snippet:0'), [{ directive: 'max-snippet:0', scope: 'all' }], 'a value directive is not a scope');
  assert.deepEqual(parseXRobotsTag('otherbot: noindex').map((d) => d.scope), ['otherbot']);
  assert.deepEqual(robotsSignals(parseXRobotsTag('otherbot: noindex')), [], 'another crawler\'s noindex is not Google\'s');

  assert.deepEqual(metaRobotsDirectives('<meta name="robots" content="noindex, follow"><meta name="description" content="noindex">'), [
    { directive: 'noindex', scope: 'all' }, { directive: 'follow', scope: 'all' },
  ]);
  assert.deepEqual(pageSignals(page('<meta content="nosnippet" name="googlebot">'), null), ['robots_nosnippet']);
  assert.deepEqual(pageSignals(page('<meta name="robots" content="none">'), null), ['robots_noindex']);
  assert.deepEqual(pageSignals(page('<meta name="robots" content="noai, noimageai">'), null), ['robots_noai']);
  assert.deepEqual(pageSignals(page(''), 'noai'), ['robots_noai']);
  assert.deepEqual(pageSignals(page('<meta name="robots" content="index, follow, max-image-preview:large">'), null), []);
});

test('recommendations: page mode plain, site mode "N of M sampled pages" with URLs, stable keys and priorities', () => {
  const one = pageSignalRecommendations([{ url: 'https://example.com/a', signals: ['robots_noindex', 'schema_same_as'] }], false);
  assert.deepEqual(one.map((r) => [r.key, r.priority]), [['robots_noindex', 'high'], ['schema_same_as', 'low']]);
  assert.equal(one[0].urls, undefined);
  assert.ok(!/sampled/.test(one[0].issue));

  const site = pageSignalRecommendations([
    { url: 'https://example.com/', signals: ['schema_same_as'] },
    { url: 'https://example.com/blog/a', signals: ['schema_author_missing'] },
    { url: 'https://example.com/blog/b', signals: ['schema_author_missing'] },
  ], true);
  const author = site.find((r) => r.key === 'schema_author_missing');
  assert.match(author.issue, /2 of 3 sampled pages/);
  assert.deepEqual(author.urls, ['https://example.com/blog/a', 'https://example.com/blog/b']);
  for (const r of site) assert.doesNotMatch(`${r.issue} ${r.fix}`, /\bcit(e|ation)s? (more|guaranteed)|will be cited/i);
});

test('sitemap: lastmod per <url>, identical dates and a missing robots.txt Sitemap line', () => {
  const urlset = (n, day) => `<?xml version="1.0"?><urlset>${Array.from({ length: n }, (_, i) =>
    `<url><loc>https://example.com/p${i}</loc><lastmod>${day ?? `2026-11-${String(i + 1).padStart(2, '0')}`}T10:00:00+00:00</lastmod></url>`).join('')}</urlset>`;
  assert.equal(sitemapLastmods(urlset(3)).length, 3);
  assert.deepEqual(sitemapLastmods('<sitemapindex><sitemap><loc>x</loc><lastmod>2026-01-01</lastmod></sitemap></sitemapindex>'), []);

  const base = { urls: ['https://example.com/p0'], source: 'sitemap', from: 'https://example.com/sitemap.xml', partial: false };
  const same = sitemapRecommendations({ ...base, lastmods: sitemapLastmods(urlset(LASTMOD_MIN_URLS, '2026-12-20')), robotsListsSitemap: true });
  assert.deepEqual(same.map((r) => r.key), ['sitemap_lastmod_identical']);
  assert.match(same[0].issue, /All 10 URLs .* same date \(2026-12-20\)/);
  assert.deepEqual(sitemapRecommendations({ ...base, lastmods: sitemapLastmods(urlset(LASTMOD_MIN_URLS - 1, '2026-12-20')), robotsListsSitemap: true }), [], 'too few dated URLs');
  assert.deepEqual(sitemapRecommendations({ ...base, lastmods: sitemapLastmods(urlset(20)), robotsListsSitemap: true }), []);
  assert.deepEqual(sitemapRecommendations({ ...base, lastmods: [], robotsListsSitemap: false }).map((r) => r.key), ['sitemap_not_in_robots']);
  assert.deepEqual(sitemapRecommendations({ urls: ['https://example.com/a'], source: 'links', from: 'https://example.com/', partial: false, robotsListsSitemap: false }), [], 'no sitemap, nothing to say');
});

test('discovery records whether robots.txt lists the sitemap and collects lastmods from child sitemaps', async () => {
  const o = 'https://example.com';
  const files = {
    [`${o}/sitemap.xml`]: `<sitemapindex><sitemap><loc>${o}/posts.xml</loc></sitemap></sitemapindex>`,
    [`${o}/posts.xml`]: `<urlset><url><loc>${o}/a</loc><lastmod>2026-12-01</lastmod></url><url><loc>${o}/b</loc></url></urlset>`,
  };
  const get = async (url) => (files[url] ? { status: 200, body: files[url] } : { status: 404, body: '' });
  const unlisted = await discoverSiteUrls(o, 'User-agent: *\nAllow: /', '', get);
  assert.equal(unlisted.robotsListsSitemap, false);
  assert.deepEqual(unlisted.lastmods, ['2026-12-01']);
  const listed = await discoverSiteUrls(o, `Sitemap: ${o}/sitemap.xml`, '', get);
  assert.equal(listed.robotsListsSitemap, true);
});

test('every new key has its own VERIFY line in the fix brief', () => {
  const src = readFileSync(new URL('../../supabase/functions/_shared/geo/fix-brief.ts', import.meta.url), 'utf8');
  for (const key of ['robots_noindex', 'robots_nosnippet', 'robots_noai', 'schema_same_as', 'schema_author_missing', 'schema_author_org',
    'schema_rich_result_limited', 'schema_offer_missing', 'sitemap_not_in_robots', 'sitemap_lastmod_identical']) {
    assert.match(src, new RegExp(`\\n  ${key}: '`), key);
  }
  const brief = buildFixBrief({
    url: 'https://example.com/', created_at: '2026-12-23T10:00:00Z', score_version: 8, overall_score: 60, content_score: 60,
    technical_score: 60, schema_score: 60, crawler_score: 60, freshness_score: 60, citability_score: null, citability_details: null,
    findings: {}, schema_types: [], crawler_access: {},
    recommendations: pageSignalRecommendations([{ url: 'https://example.com/', signals: ['robots_nosnippet'] }], false),
  });
  assert.match(brief, /max-snippet:0` in the X-Robots-Tag header/);
});

test('geo-analyze: page signals carry no score weight (SCORE_VERSION stays 8)', () => {
  const src = readFileSync(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), 'utf8');
  assert.match(src, /const SCORE_VERSION = 8;/);
  assert.match(src, /pageSignalRecommendations\(/);
  assert.match(src, /homeXRobotsTag: pageRes\.value\.headers\.get\('x-robots-tag'\)/);
});
