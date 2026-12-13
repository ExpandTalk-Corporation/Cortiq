// tests/foundation/owner-risk.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownerRiskSection, applyDecisions, OWNER_SUGGESTIONS_MAX } from '../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import { scopeLine, ART9_LABEL } from '../../supabase/functions/_shared/privacy-intel/owner-copy.ts';
import { ART9_CATEGORIES } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';

const GA4 = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=page_view&dl=~';
const browserPage = (path, url, meta = {}) => ({
  path, legacy: false, failed: false,
  browser: { pageMeta: { title: meta.title ?? null, h1: null, lang: 'sv', referrerPolicy: null },
    states: [{ state: 'accept', requests: [{ url }], cookies: [] }] },
});
const site = (pages) => ({ origin: 'https://www.clinic.example', pages });

test('ownerRiskSection: suggested page → sensitive_transfer level 5 unconfirmed + one suggestion', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4), browserPage('/om-oss', GA4)]), { preset: null, decisions: [] });
  assert.equal(s.pagesTested, 2);
  const ivf = s.pages.find((p) => p.path === '/ivf');
  assert.equal(ivf.sensitivity.level, 'suggested');
  const st = ivf.observations.find((o) => o.cls === 'sensitive_transfer');
  assert.equal(st.level, 5);
  assert.equal(st.confirmed, false);
  assert.deepEqual(s.suggestions, [{ path_pattern: '/ivf', category: 'health', matched_term: 'ivf' }]);
  assert.ok(!s.pages.some((p) => p.path === '/om-oss'), 'pages with nothing to show are left out');
});

test('ownerRiskSection: hits array never leaves the section; no query values', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: null, decisions: [] });
  const json = JSON.stringify(s);
  assert.ok(!json.includes('"hits"'));
  assert.ok(!json.includes('G-ABC1234'), 'no parameter values');
});

test('ownerRiskSection: preset → confirmed, no suggestions', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: 'health', decisions: [] });
  assert.equal(s.suggestions.length, 0);
  assert.equal(s.pages[0].observations.find((o) => o.cls === 'sensitive_transfer').confirmed, true);
});

test('ownerRiskSection: an already-decided path is not suggested again', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]),
    { preset: null, decisions: [{ pattern: '/ivf', category: 'health', status: 'suggested' }] });
  assert.equal(s.suggestions.length, 0);
});

test('ownerRiskSection: suggestions are capped', () => {
  const pages = Array.from({ length: OWNER_SUGGESTIONS_MAX + 5 }, (_, i) => browserPage(`/ivf-${i}`, GA4));
  assert.equal(ownerRiskSection(site(pages), { preset: null, decisions: [] }).suggestions.length, OWNER_SUGGESTIONS_MAX);
});

test('ownerRiskSection: no browser pages → null', () => {
  assert.equal(ownerRiskSection(site([{ path: '/', legacy: false, failed: false, fetch: {} }]), { preset: null, decisions: [] }), null);
});

test('applyDecisions: confirm marks rows confirmed; reject hides term rows and clears the suggestion', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: null, decisions: [] });
  const c = applyDecisions(s, [{ pattern: '/ivf', category: 'health', status: 'confirmed' }]);
  assert.equal(c.pages[0].sensitivity.level, 'confirmed');
  assert.ok(c.pages[0].observations.filter((o) => o.cls === 'sensitive_transfer').every((o) => o.confirmed));
  const r = applyDecisions(s, [{ pattern: '/ivf', category: 'health', status: 'rejected' }]);
  assert.equal(r.pages[0]?.sensitivity.level ?? 'none', 'none');
  assert.ok(!(r.pages[0]?.observations ?? []).some((o) => o.cls === 'sensitive_transfer'));
  assert.ok(!r.suggestions.some((x) => x.path_pattern === '/ivf'));
  assert.equal(s.pages[0].sensitivity.level, 'suggested', 'input not mutated');
});

test('scopeLine and ART9_LABEL', () => {
  assert.equal(scopeLine(12), '12 pages tested. Sensitive pages not tested are not included.');
  assert.equal(scopeLine(1), '1 page tested. Sensitive pages not tested are not included.');
  for (const c of ART9_CATEGORIES) assert.ok(ART9_LABEL[c], c);
});

test('owner copy avoids forbidden wording', () => {
  const FORBIDDEN = /unlawful|illegal|violat|breach|non-compliant|compliance score|special-category data|GDPR-compliant|no sensitive transfers/i;
  for (const f of ['supabase/functions/_shared/privacy-intel/owner-copy.ts', 'supabase/functions/_shared/tracking-check/owner-risk.ts']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), FORBIDDEN, f);
  }
});
