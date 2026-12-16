// Spec 2026-12-02 §13a + AC20 (mapping part) + §7.5 bundling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMP_IDS, DEFAULT_CATEGORIES, cortiqBannerConfig, oneTrustConfig, resolveCmpCategories, bundledChoices } from '../../supabase/functions/_shared/cmp-categories.ts';
import { PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';

const ONETRUST_FIXTURE = { DomainData: { Groups: [
  { OptanonGroupId: 'C0001', GroupName: 'Strictly Necessary Cookies' },
  { OptanonGroupId: 'C0002', GroupName: 'Performance Cookies' },
  { OptanonGroupId: 'C0003', GroupName: 'Functional Cookies' },
  { OptanonGroupId: 'C0004', GroupName: 'Targeting Cookies' },
  { OptanonGroupId: 'C0005', GroupName: 'Social Media Cookies' },
  { OptanonGroupId: 'C0009', GroupName: 'Analytics Partners' },
  { OptanonGroupId: 'C0010', GroupName: 'Kundresa' },
] } };

test('every default category uses known purposes and every CMP has a necessary category', () => {
  for (const id of CMP_IDS) {
    assert.ok(DEFAULT_CATEGORIES[id].some((c) => c.necessary), id);
    for (const c of DEFAULT_CATEGORIES[id]) assert.ok(c.purposes.every((p) => PURPOSES.includes(p)), `${id}.${c.id}`);
  }
});

test('the CortIQ banner map mirrors consent-banner.js Consent Mode signals', () => {
  const m = Object.fromEntries(DEFAULT_CATEGORIES.cortiq.map((c) => [c.id, c.signals]));
  assert.deepEqual([...m.analytics], ['analytics_storage']);
  assert.deepEqual([...m.marketing], ['ad_storage', 'ad_user_data', 'ad_personalization']);
  assert.deepEqual([...m.preferences], ['functionality_storage', 'personalization_storage']);
  assert.deepEqual([...m.necessary], ['security_storage']);
});

test('only the categories the site configured exist (CortIQ data-categories)', () => {
  const cats = resolveCmpCategories('cortiq', cortiqBannerConfig('analytics'));
  assert.deepEqual(cats.map((c) => c.id), ['necessary', 'analytics']);
  assert.deepEqual(resolveCmpCategories('cortiq', cortiqBannerConfig(' Marketing , bogus ')).map((c) => c.id), ['necessary', 'marketing']);
  assert.deepEqual(cortiqBannerConfig(null), cortiqBannerConfig('analytics'), 'same default as parseCategories');
  assert.ok(cats.every((c) => c.mapping === 'default_mapping' && c.note === 'default mapping — not read from the site\'s configuration'));
});

test('AC20: OneTrust C0001–C0005 map by id, labelled as default mapping', () => {
  const cats = resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE));
  const by = Object.fromEntries(cats.map((c) => [c.id, c]));
  assert.equal(by.C0001.necessary, true);
  assert.deepEqual([...by.C0002.purposes], ['statistics']);
  assert.deepEqual([...by.C0003.purposes], []);
  assert.ok(by.C0004.purposes.includes('ad_personalization'));
  assert.equal(by.C0005.checkManually, true);
  for (const id of ['C0001', 'C0002', 'C0003', 'C0004']) assert.equal(by[id].mapping, 'default_mapping', id);
});

test('AC20: a custom OneTrust group maps by its name and is always checked manually', () => {
  const by = Object.fromEntries(resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE)).map((c) => [c.id, c]));
  assert.equal(by.C0009.mapping, 'group_name');
  assert.deepEqual([...by.C0009.purposes], ['statistics']);
  assert.equal(by.C0009.checkManually, true);
});

test('Review Focus 4: a custom group with an unknown name is never given a purpose', () => {
  const by = Object.fromEntries(resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE)).map((c) => [c.id, c]));
  assert.equal(by.C0010.mapping, 'unknown');
  assert.deepEqual([...by.C0010.purposes], []);
  assert.equal(by.C0010.checkManually, true);
  assert.equal(by.C0010.necessary, false);
});

test('Review Focus 4: a standard group whose site name points elsewhere is flagged for a manual check', () => {
  const cfg = oneTrustConfig({ DomainData: { Groups: [{ OptanonGroupId: 'C0002', GroupName: 'Marketing Cookies' }] } });
  const [c] = resolveCmpCategories('onetrust', cfg);
  assert.equal(c.checkManually, true);
  assert.match(c.note, /group name suggests other purposes/);
});

test('AC20: the site configuration wins over the default map', () => {
  const cfg = { categories: [{ id: 'necessary' }, { id: 'analytics', purposes: ['statistics'] }] };
  const by = Object.fromEntries(resolveCmpCategories('cortiq', cfg).map((c) => [c.id, c]));
  assert.deepEqual([...by.analytics.purposes], ['statistics'], 'default would add conversion');
  assert.equal(by.analytics.mapping, 'site_configuration');
  assert.equal(by.analytics.note, null);
  assert.equal(by.necessary.mapping, 'default_mapping');
});

test('no configuration: the default map for every category, each labelled', () => {
  const cats = resolveCmpCategories('cookiebot');
  assert.deepEqual(cats.map((c) => c.id), ['necessary', 'preferences', 'statistics', 'marketing']);
  assert.ok(cats.every((c) => c.mapping === 'default_mapping'));
});

test('oneTrustConfig returns null for anything that is not a domain JSON', () => {
  assert.equal(oneTrustConfig(null), null);
  assert.equal(oneTrustConfig({ DomainData: {} }), null);
  assert.equal(oneTrustConfig('x'), null);
});

test('§7.5: several purposes under one choice needs review, with PTS as the source; no approval wording', () => {
  const findings = bundledChoices(resolveCmpCategories('cortiq', cortiqBannerConfig('analytics,marketing')));
  const marketing = findings.find((f) => f.categoryId === 'marketing');
  assert.equal(marketing.text, 'Several purposes under one choice — needs review');
  assert.ok(marketing.sources.some((s) => s.ref === 'https://pts.se/internet-och-telefoni/kakor-cookies/'));
  assert.equal(findings.some((f) => f.categoryId === 'necessary'), false);
  for (const f of findings) assert.doesNotMatch(f.text, /compliant|approved|no consent needed/i);
});
