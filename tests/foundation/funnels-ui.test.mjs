// tests/foundation/funnels-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateSteps, newStep, exploreRange, coverageText, pageScopeText, percent, cleanStepPath, cleanSteps, FUNNEL_COPY,
} from '../../src/lib/funnelSteps.ts';
import { NAV_SECTIONS } from '../../src/components/dashboard/nav/navSections.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const step = (name, match) => ({ name, match });

test('validateSteps mirrors funnel_steps_valid', () => {
  const ok = [step('Product', { page_path: '/products', path_match: 'prefix' }), step('Cart', { event_name: 'add_to_cart' })];
  assert.equal(validateSteps(ok), null);
  assert.match(validateSteps([ok[0]]), /2–10 steps/);
  assert.match(validateSteps(Array.from({ length: 11 }, () => ok[1])), /2–10 steps/);
  assert.match(validateSteps([ok[0], step(' ', { event_name: 'x' })]), /name/);
  assert.match(validateSteps([ok[0], step('A', {})]), /event or a page/);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'Add To Cart' })]), /event name/);
  assert.match(validateSteps([ok[0], step('A', { page_path: 'products' })]), /start with \//);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'x', props: { 'Bad-Key': 'v' } })]), /property name/);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'x', props: { color: {} } })]), /text, a number or true\/false/);
  assert.equal(validateSteps([ok[0], step('A', { event_name: 'x', props: { item_category: 'shoes', price: 10, sale: true } })]), null);
  assert.deepEqual(newStep(), { name: '', match: { event_name: 'page_view', path_match: 'exact' } });
});

// Mirrors public.funnel_clean_path (migration 20261218000002, controller ruling F5).
test('cleanStepPath mirrors funnel_clean_path', () => {
  assert.equal(cleanStepPath('/checkout?step=2'), '/checkout', 'query dropped');
  assert.equal(cleanStepPath('/checkout#top'), '/checkout', 'fragment dropped');
  assert.equal(cleanStepPath('/checkout/?a=1#b'), '/checkout', 'query, fragment and trailing slash');
  assert.equal(cleanStepPath('/checkout#a?b'), '/checkout', '? after # is part of the fragment');
  assert.equal(cleanStepPath('/cart/'), '/cart', 'trailing slash dropped');
  assert.equal(cleanStepPath('/cart///'), '/cart', 'several trailing slashes dropped');
  assert.equal(cleanStepPath('/'), '/', '/ itself kept');
  assert.equal(cleanStepPath('///'), '/', 'only slashes becomes /');
  assert.equal(cleanStepPath('/?q=1'), '/', '/ with a query');
  assert.equal(cleanStepPath('/Products/Shoes'), '/Products/Shoes', 'case kept');
  assert.equal(cleanStepPath('/order/123'), '/order/123', 'no :id masking');
  assert.equal(cleanStepPath(''), '');
});

test('cleanSteps cleans only page_path and leaves other steps alone', () => {
  const steps = [step('A', { page_path: '/cart/?x', path_match: 'prefix' }), step('B', { event_name: 'purchase' })];
  assert.deepEqual(cleanSteps(steps), [step('A', { page_path: '/cart', path_match: 'prefix' }), step('B', { event_name: 'purchase' })]);
  assert.equal(steps[0].match.page_path, '/cart/?x', 'input not mutated');
});

test('exploreRange keeps the last 31 days', () => {
  assert.deepEqual(exploreRange('2026-12-01', '2026-12-10'), { from: '2026-12-01', to: '2026-12-10', clipped: false });
  assert.deepEqual(exploreRange('2026-10-01', '2026-12-10'), { from: '2026-11-10', to: '2026-12-10', clipped: true });
  assert.deepEqual(exploreRange('2026-11-10', '2026-12-10'), { from: '2026-11-10', to: '2026-12-10', clipped: false }, '31 days inclusive');
});

test('coverage and page-scope copy', () => {
  assert.equal(coverageText(null), null);
  assert.match(coverageText({ kind: 'exact', consented_visits: 10, all_visits: 40, rate: 0.25 }), /25%.*10 of 40 visits/);
  assert.doesNotMatch(coverageText({ kind: 'exact', consented_visits: 10, all_visits: 40, rate: 0.25 }), /estimate/);
  assert.match(coverageText({ kind: 'estimate', answers: 4, rate: 0.75 }), /estimate/);
  assert.match(coverageText({ kind: 'estimate', answers: 4, rate: 0.75 }), /75%/);
  assert.equal(pageScopeText(0), null);
  assert.equal(pageScopeText(3), '3 visits were measured per page view and are not included.');
  assert.equal(pageScopeText(1), '1 visit was measured per page view and is not included.');
  assert.equal(percent(null), '–');
  assert.equal(percent(0.1234), '12.3%');
  assert.match(FUNNEL_COPY.subtitle, /visits with consent/);
  assert.match(FUNNEL_COPY.subtitle, /within the same visit/);
});

// Controller ruling F6: funnel_coverage returns rate NULL when there is nothing to divide by.
test('coverage with a null rate says there is no data', () => {
  const exact = coverageText({ kind: 'exact', consented_visits: 0, all_visits: 0, rate: null });
  assert.match(exact, /no data/i);
  assert.doesNotMatch(exact, /NaN|null|%/);
  assert.doesNotMatch(exact, /estimate/);
  const est = coverageText({ kind: 'estimate', answers: 0, rate: null });
  assert.match(est, /no data/i);
  assert.match(est, /estimate/);
  assert.doesNotMatch(est, /NaN|null|%/);
});

test('Funnels is in the Conversions menu, date-aware, and rendered', () => {
  const conv = NAV_SECTIONS.find((s) => s.id === 'conversions').items.map((i) => i.value);
  assert.ok(conv.includes('funnels'));
  const tabs = read('../../src/components/dashboard/DashboardTabs.tsx');
  assert.match(tabs.match(/DATE_AWARE = new Set\(\[([\s\S]*?)\]\)/)[1], /'funnels'/);
  assert.match(tabs, /TabsContent value="funnels"/);
  assert.match(tabs, /<FunnelsTab siteId=\{selectedSite\.id\} \/>/);
});

test('the tab has empty, loading, no-data, page-scope and estimate states', () => {
  const tab = read('../../src/components/dashboard/tabs/FunnelsTab.tsx');
  assert.match(tab, /FUNNEL_COPY\.empty/, 'empty state: no funnels');
  assert.match(tab, /FUNNEL_COPY\.noData/, 'no consented visits in the range');
  assert.match(tab, /<Skeleton/, 'loading state');
  assert.match(tab, /pageScopeText\(report\.page_scope_visits\)/);
  assert.match(tab, /coverageText\(report\.coverage\)/);
  assert.match(tab, /FUNNEL_COPY\.backfill/);
  assert.match(tab, /FUNNEL_COPY\.subtitle/);
  const lib = read('../../src/lib/funnelSteps.ts');
  for (const key of ['empty', 'noData', 'backfill', 'subtitle', 'prefixHint', 'exploreClipped']) assert.match(lib, new RegExp(`${key}:`));
  const editor = read('../../src/components/dashboard/funnels/FunnelStepEditor.tsx');
  assert.match(editor, /FUNNEL_COPY\.prefixHint/, 'hint about :id paths');
});

test('the editor cleans page paths on save (ruling F5)', () => {
  const tab = read('../../src/components/dashboard/tabs/FunnelsTab.tsx');
  assert.match(tab, /cleanSteps\(draft\.steps\)/);
});

test('hooks: report and exploration through RPCs, saves through the funnels table', () => {
  assert.match(read('../../src/hooks/useFunnelReport.ts'), /rpc\('get_funnel_report'/);
  assert.match(read('../../src/hooks/useFunnelReport.ts'), /queryKey: \['funnel-report', siteId, funnelId, from, to\]/);
  assert.match(read('../../src/hooks/useFunnelExplore.ts'), /rpc\('explore_funnel'/);
  const f = read('../../src/hooks/useFunnels.ts');
  assert.match(f, /from\('funnels'\)/);
  assert.match(f, /\.eq\('is_active', true\)/);
});
