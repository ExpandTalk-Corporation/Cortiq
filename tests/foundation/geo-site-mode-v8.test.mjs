// AI Visibility score model v8: site mode samples a deep page per section first, estimates thin pages only
// from deep pages, never flags a hub or utility page as HIGH thin, and short text (cards, feature boxes, hero)
// is not a passage. All sites here are synthetic (example.com / example.se).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  samplePages, sectionResults, sectionRecommendations, isUtilityPage, MAX_PAGES,
} from '../../supabase/functions/_shared/geo/site-sample.ts';
import { analyzeCitability, extractBlocks, MIN_PASSAGE_WORDS } from '../../supabase/functions/_shared/geo/citability.ts';
import { buildFixBrief } from '../../supabase/functions/_shared/geo/fix-brief.ts';

const words = (n, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');

test('sampling: a section with more than one URL gives a deep page in round 0, even when 1-URL sections fill the cap', () => {
  const o = 'https://example.com';
  const urls = [
    `${o}/guides/`, `${o}/guides/setup`, `${o}/guides/consent`, `${o}/guides/server-side`,
    ...Array.from({ length: 20 }, (_, i) => `${o}/page-${String(i).padStart(2, '0')}`),
  ];
  const { picks } = samplePages(`${o}/`, urls);
  assert.equal(picks.length, MAX_PAGES);
  const guides = picks.filter((p) => p.section === '/guides/');
  assert.ok(guides.length >= 1);
  assert.equal(guides[0].role, 'deep', 'the first guides pick is an article, not the hub');
  assert.equal(guides[0].url, `${o}/guides/setup`);

  const small = samplePages(`${o}/`, [`${o}/blog/`, `${o}/blog/a`, `${o}/blog/b`]).picks.slice(1).map((p) => p.url);
  assert.deepEqual(small, [`${o}/blog/a`, `${o}/blog/`], 'deep first, then the hub');
  const hubOnly = samplePages(`${o}/`, [`${o}/contact`]).picks.slice(1);
  assert.deepEqual(hubOnly.map((p) => p.role), ['hub']);
});

const pageRow = (url, section, role, words, extra = {}) => ({ url, section, role, status: 200, words, rendering: 'server-rendered', thin: words < 300, stub: false, schemaTypes: [], ...extra });

test('estimate: only from sampled deep pages; a thin hub never extrapolates to deep pages', () => {
  const o = 'https://example.com';
  const sections = [{ section: '/guides/', urlCount: 7, deepCount: 6 }];
  const hubThin = sectionResults(sections, [
    pageRow(`${o}/guides/`, '/guides/', 'hub', 80),
    pageRow(`${o}/guides/setup`, '/guides/', 'deep', 900),
  ], []);
  assert.equal(hubThin[0].thin, 1);
  assert.equal(hubThin[0].estimatedThin, null, 'hub thinness says nothing about the articles');

  const deepThin = sectionResults(sections, [
    pageRow(`${o}/guides/`, '/guides/', 'hub', 80),
    pageRow(`${o}/guides/setup`, '/guides/', 'deep', 120),
    pageRow(`${o}/guides/consent`, '/guides/', 'deep', 900),
  ], []);
  assert.equal(deepThin[0].estimatedThin, 3, '6 deep URLs × 1 of 2 sampled deep pages');
});

test('hub and utility pages: at most a low note, never HIGH thin', () => {
  const o = 'https://example.com';
  for (const p of ['/contact', '/kontakt', '/about', '/om-oss', '/privacy-policy', '/integritetspolicy', '/cookies', '/terms', '/legal/privacy', '/sv/villkor']) {
    assert.equal(isUtilityPage(`${o}${p}`), true, p);
  }
  for (const p of ['/', '/guides/setup', '/products/contact-lenses-x', '/blog/about-our-method']) {
    assert.equal(isUtilityPage(`${o}${p}`), false, p);
  }
  const pages = [
    pageRow(`${o}/guides/`, '/guides/', 'hub', 60),
    pageRow(`${o}/contact`, '/contact/', 'hub', 40),
    pageRow(`${o}/legal/privacy`, '/legal/', 'deep', 90),
  ];
  const sections = sectionResults([
    { section: '/guides/', urlCount: 1, deepCount: 0 },
    { section: '/contact/', urlCount: 1, deepCount: 0 },
    { section: '/legal/', urlCount: 3, deepCount: 3 },
  ], pages, []);
  const recs = sectionRecommendations(sections, pages, 'sitemap').filter((r) => r.key === 'section_thin');
  assert.equal(recs.length, 3);
  for (const r of recs) {
    assert.equal(r.priority, 'low', r.issue);
    assert.doesNotMatch(r.issue, /estimate/);
    assert.match(r.issue, /hub|utility/i);
  }
  const legal = sections.find((s) => s.section === '/legal/');
  assert.equal(legal.estimatedThin, null, 'utility pages are not extrapolated');

  // A thin article still gets the full priority.
  const deep = [pageRow(`${o}/guides/a`, '/guides/', 'deep', 100), pageRow(`${o}/guides/b`, '/guides/', 'deep', 120)];
  const deepRecs = sectionRecommendations(sectionResults([{ section: '/guides/', urlCount: 10, deepCount: 10 }], deep, []), deep, 'sitemap');
  assert.equal(deepRecs.find((r) => r.key === 'section_thin').priority, 'high');
});

test('geo-analyze: thin_content on a utility URL is a low note, otherwise high', () => {
  const src = readFileSync(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), 'utf8');
  assert.match(src, /isUtilityPage\(url\)/);
  assert.match(src, /const SCORE_VERSION = 8;/);
  assert.match(src, /v8 \(2026-12\)[\s\S]*not directly comparable/);
});

test('passages: text under 60 words (cards, feature boxes, hero) is not a passage', () => {
  assert.equal(MIN_PASSAGE_WORDS, 60);
  const cards = ['Fast', 'Private', 'Open'].map((t) => `<h3>${t}</h3><p>${words(25, t)}</p>`).join('');
  const html = `<html lang="en"><body><h1>Product</h1><p>${words(30, 'hero')}</p>${cards}
    <h2>How it works</h2><p>${'The tracker is a small script that you add to the page. '.repeat(8)}</p></body></html>`;
  const blocks = extractBlocks(html);
  assert.deepEqual(blocks.map((b) => b.heading), ['How it works']);
  const cit = analyzeCitability(html);
  assert.equal(cit.passages, 1);
  assert.ok(cit.bottom.every((p) => p.wordCount >= 60));
});

const auditRow = (cit, version = 8) => ({
  url: 'https://example.com/', created_at: '2026-12-23T10:00:00Z', score_version: version,
  overall_score: 50, content_score: 50, technical_score: 50, schema_score: 50, crawler_score: 50, freshness_score: 50, citability_score: 40,
  citability_details: cit, findings: {}, recommendations: [], schema_types: [], crawler_access: {},
});
const passage = (heading, wordCount, total) => ({ heading, wordCount, total, grade: 'C', preview: 'Text …' });

test('fix brief: short passages from older rows are not listed; few real passages are said plainly', () => {
  const v7 = buildFixBrief(auditRow({
    passages: 4, language: 'en', reliable: true,
    bottom: [passage('Fast', 25, 30), passage('Private', 30, 32), passage('Hero', 45, 40), passage('How it works', 150, 50)],
  }, 7));
  const section = v7.slice(v7.indexOf('## Passages'));
  assert.doesNotMatch(section, /"Fast"|"Private"|"Hero"/);
  assert.match(section, /"How it works"/);
  assert.match(v7, /score model v7[^\n]*not directly comparable|not directly comparable[^\n]*v7/i);

  const few = buildFixBrief(auditRow({ passages: 1, language: 'en', reliable: true, bottom: [passage('How it works', 150, 80)] }));
  assert.match(few, /Few real passages/);
  assert.match(few, /60 words/);
  assert.doesNotMatch(few, /Aim for 134–167 words/);
  assert.doesNotMatch(buildFixBrief(auditRow({ passages: 6, language: 'en', reliable: true, bottom: [passage('A', 150, 80)] })), /Few real passages/);
});
