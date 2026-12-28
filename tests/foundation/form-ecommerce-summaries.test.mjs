// tests/foundation/form-ecommerce-summaries.test.mjs
// Form funnel and ecommerce summary are counted in the database (spec 2026-11-29-funnel-engine-design.md §5):
// get_form_funnel replaces the empty form_field_analytics read, get_ecommerce_summary the capped client fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: get_form_funnel (and get_ecommerce_summary) count correctly, owner only, not anon', async () => {
  const db = new PGlite();
  const sql = read('./form-ecommerce-summaries.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});

test('the form funnel reads get_form_funnel on the global date filter, never form_field_analytics', () => {
  const hook = read('../../src/hooks/useFormAnalytics.tsx');
  assert.match(hook, /rpc\('get_form_funnel'/);
  assert.match(hook, /queryKey: \['form-funnel', siteId, formId, p_from, p_to\]/);
  assert.doesNotMatch(hook, /form_field_analytics/);
  const viz = read('../../src/components/dashboard/FormFunnelVisualization.tsx');
  assert.match(viz, /useFormFunnel\(/);
  assert.doesNotMatch(viz, /@xyflow\/react/);
});

test('the ecommerce tab reads get_ecommerce_summary on the global date filter', () => {
  const hook = read('../../src/hooks/useEcommerceSummary.ts');
  assert.match(hook, /rpc\('get_ecommerce_summary'/);
  assert.match(hook, /queryKey: \['ecommerce-summary', siteId, filters\.from, filters\.to, timeZone\]/);
  assert.match(read('../../src/components/dashboard/tabs/EcommerceTab.tsx'), /useEcommerceSummary\(selectedSiteId\)/);
});

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|jsx?)$/.test(n) ? [p] : [];
  });
}

test('no frontend code selects ecommerce_events rows (the capped client-side count is gone)', () => {
  const src = fileURLToPath(new URL('../../src', import.meta.url));
  const hits = walk(src).filter((f) => !f.includes('integrations') && /from\(['"]ecommerce_events['"]\)/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});
