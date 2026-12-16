// Spec 2026-12-12 §5, §7: the public Tracking Check risk section shows levels 1–4 only — never sensitivity, level 5,
// a matched term or a category. Fixtures are invented (new.example), never a customer site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { riskSection, RISK_SECTION_MAX } from '../../supabase/functions/_shared/tracking-check/risk-section.ts';
import { assessPage, riskPageFrom } from '../../supabase/functions/_shared/privacy-intel/observation-classes.ts';
import { PUBLIC_CLASSES, RISK_HEADING, RISK_RULES_VERSION } from '../../supabase/functions/_shared/privacy-intel/risk.ts';
import { page, req, site, st } from './tracking-check-fixtures.mjs';

const META_TR = 'https://www.facebook.com/tr/?id=1&ev=PageView&dl=~&rl=~&fbp=~';
const CORTIQ = 'https://abc.supabase.co/functions/v1/track-event?dl=~';
const withMeta = (p, pageMeta) => ({ ...p, browser: { ...p.browser, pageMeta } });

// The clinic case of spec §7 on a synthetic probe observation (the CI browser harness comes with PI PR 4).
const clinicPage = () => withMeta(page('/fertilitet/ivf/', { states: [
  st('none', { requests: [req(META_TR, 'image')] }),
  st('reject', { requests: [req(CORTIQ, 'xhr')] }),
  st('accept', { requests: [req(META_TR, 'image')] }),
] }), { title: 'IVF treatment', h1: 'Fertility clinic', lang: 'sv', referrerPolicy: null });

test('clinic case: logged-in view has level 5 (unconfirmed); public section has no level 5, term or category', () => {
  const full = assessPage(riskPageFrom(clinicPage()), { siteHost: 'new.example', preset: null });
  const s5 = full.observations.find((o) => o.cls === 'sensitive_transfer' && o.state === 'none');
  assert.equal(s5.assessment.level, 5);
  assert.equal(s5.assessment.confirmed, false);

  const section = riskSection(site('target', [clinicPage()]));
  const json = JSON.stringify(section);
  assert.ok(section.observations.length > 0);
  assert.ok(section.observations.every((o) => o.level <= 4 && PUBLIC_CLASSES.includes(o.cls)));
  assert.doesNotMatch(json, /"(term|category|sensitivity|confirmed|pageParams|referrer|undetermined)"/);
  assert.doesNotMatch(json, /sensitive_transfer|health|Very high/);
});

test('section: heading, version, pages tested, sorted by level then path', () => {
  const shop = page('/shop/', { states: [st('none', { requests: [req('https://cdn.unknown-widget.example/w.js')] }), st('reject'), st('accept')] });
  const section = riskSection(site('target', [shop, clinicPage(), page('/old/', { legacy: true })]));
  assert.equal(section.heading, RISK_HEADING);
  assert.equal(section.version, RISK_RULES_VERSION);
  assert.equal(section.pagesTested, 2);
  assert.equal(section.truncated, false);
  // The clinic's "reject" CortIQ request (processor, no identifier) is a plain request before consent.
  assert.deepEqual(section.observations.map((o) => [o.level, o.path, o.cls, o.state]), [
    [4, '/fertilitet/ivf/', 'tracking_before_consent', 'none'],
    [3, '/fertilitet/ivf/', 'request_before_consent', 'reject'],
    [3, '/shop/', 'request_before_consent', 'none'],
  ]);
});

test('a page with an errored state still counts with its usable states; failed and browser-less pages do not', () => {
  const partly = page('/a/', { states: [st('none', { requests: [req(META_TR, 'image')] }), st('reject', { error: 'timeout' }), st('accept')] });
  const section = riskSection(site('target', [partly, page('/b/', { failed: 'timeout' }), page('/c/', { states: null })]));
  assert.equal(section.pagesTested, 1);
  assert.deepEqual(section.observations.map((o) => o.state), ['none']);
});

test('no browser result at all gives no section (older runs, fetch-only)', () => {
  assert.equal(riskSection(site('target', [page('/', { states: null })])), null);
  assert.equal(riskSection(site('target', [])), null);
});

// I-1: the initial guard only checks that *some* page has a browser observation; after filtering it can still
// end up with zero usable pages, which must not be reported as "0 pages tested ... CortIQ saw none of the
// observation types below" (that copy implies a clean run, not a degenerate one).
test('I-1: a run where every browser page is dropped by filtering gives no section, not an empty one', () => {
  // All browser pages failed: `failed` is set, but the fixture still attaches a (default) browser observation.
  assert.equal(riskSection(site('target', [page('/a/', { failed: 'timeout' })])), null);

  // All states on the only browser page errored or were challenged: riskPageFrom drops every state.
  const allErrored = page('/b/', { states: [st('none', { error: 'timeout' }), st('reject', { challenge: true }), st('accept', { error: 'timeout' })] });
  assert.equal(riskSection(site('target', [allErrored])), null);

  // Only a legacy browser page: built directly (not via the page() fixture, which always nulls browser when
  // legacy) to cover the case where legacy data still carries a browser observation.
  const legacyWithBrowser = {
    path: '/old/', legacy: true, failed: null, fetch: null,
    browser: { url: 'https://new.example/old/', cmp: null, states: [st('none'), st('reject'), st('accept')], forms: [], hubspotForms: null },
  };
  assert.equal(riskSection(site('target', [legacyWithBrowser])), null);
});

test('a site with browser pages but nothing observed gives an empty list, not null', () => {
  const section = riskSection(site('target', [page('/')]));
  assert.deepEqual([section.pagesTested, section.observations], [1, []]);
});

test('observations are capped and the cap is reported', () => {
  const many = Array.from({ length: RISK_SECTION_MAX + 5 }, (_, i) =>
    page(`/p${i}/`, { states: [st('none', { requests: [req(`https://t${i}.tracker.example/x.js`)] }), st('reject'), st('accept')] }));
  const section = riskSection(site('target', many));
  assert.equal(section.observations.length, RISK_SECTION_MAX);
  assert.equal(section.truncated, true);
});

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

const PUBLIC_FILES = ['src/components/tracking-check/RiskSectionView.tsx', 'supabase/functions/_shared/tracking-check/risk-section.ts'];

test('public boundary (spec §5): the section code never names sensitivity, terms, categories or level 5', () => {
  for (const f of PUBLIC_FILES) {
    const src = read(f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');   // comments may explain the rule
    assert.doesNotMatch(src, /sensitiv|\bterm\b|category|Very high|LEVEL_LABEL\[5\]|undetermined|sensitivity-terms/i, f);
  }
  assert.match(read('src/components/tracking-check/RiskSectionView.tsx'), /DISCLAIMER/);
  assert.match(read('src/components/tracking-check/RiskSectionView.tsx'), /pages tested/);
});

test('copy (spec §7): no legal verdicts in the risk copy or the public section', () => {
  const FORBIDDEN = /unlawful|illegal|violat|breach|non-compliant|compliance score|special-category data|GDPR-compliant/i;
  for (const f of [...PUBLIC_FILES, 'supabase/functions/_shared/privacy-intel/risk.ts']) {
    assert.doesNotMatch(read(f), FORBIDDEN, f);
  }
});

test('ReportView renders the section only when the summary has one (older runs unchanged)', () => {
  assert.match(read('src/components/tracking-check/ReportView.tsx'), /summary\.risk && <RiskSectionView section=\{summary\.risk\} \/>/);
});

test('infrastructure note: named for registry infrastructure vendors, never a consent verdict', async () => {
  const { infrastructureVendorName } = await import('../../supabase/functions/_shared/tracking-vendors.ts');
  const { infrastructureNote } = await import('../../supabase/functions/_shared/privacy-intel/risk.ts');
  assert.equal(infrastructureVendorName('cloudflare'), 'Cloudflare (CDN, Turnstile)');
  assert.equal(infrastructureVendorName('ga4'), null);
  assert.equal(infrastructureVendorName('gtm'), null);
  assert.equal(infrastructureVendorName(null), null);
  const note = infrastructureNote('Cloudflare (CDN, Turnstile)');
  assert.match(note, /can be strictly necessary/);
  assert.match(note, /Document the purpose/);
  assert.doesNotMatch(note, /no consent (is )?needed|does not need consent|compliant|lawful/i);
  const view = read('src/components/tracking-check/RiskSectionView.tsx');
  assert.match(view, /r\.cls !== 'request_before_consent'/);
});
