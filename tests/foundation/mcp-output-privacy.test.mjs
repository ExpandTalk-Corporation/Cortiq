// Every handler, fed rows full of poison, returns none of it (spec §5.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const POISON = ['sess-SECRET', 'TEXT-SECRET', 'email=', 'FRAG-SECRET', 'x%40y.z', 'ORDER-123456'];
const URL_ = 'https://a.example.test/orders/ORDER-123456?email=x%40y.z#FRAG-SECRET';
const row = {
  id: 'r1', session_id: 'sess-SECRET', url: URL_, referrer: 'https://ref.example.test/p?email=x%40y.z#FRAG-SECRET',
  element_text: 'TEXT-SECRET', element_tag: 'a', element_class: 'btn', element_id: 'cta',
  link_key: 'partner.example.test/offer/ORDER-123456?email=x%40y.z', link_label: 'TEXT-SECRET', link_kind: 'link', click_count: 3,
  ai_platform: 'chatgpt', bot_type: 'GPTBot', bot_name: 'GPTBot', request_type: 'training', grid_x: 10, grid_y: 20,
  conversion_page: URL_, pages_viewed: [URL_], time_on_page: 5, duration_seconds: 30, page_views: 2, device_type: 'desktop',
  form_id: 'f1', form_type: 'contact', step_index: 0, step_name: 'Start', sessions_entered: 1, sessions_completed: 1,
  incident_count: 2, visitor_count: 1, step_number: 1, lcp: 1200, cls: 0.01, started_at: '2026-01-02T00:00:00Z',
  viewed_at: '2026-01-02T00:00:00Z', created_at: '2026-01-02T00:00:00Z', day: '2026-01-02', site_name: 'Site',
};
const { client } = mockDatabase((op) => (op.range && op.range[0] > 0 ? { data: [], error: null, count: 0 } : { data: [row], error: null, count: 1 }));

for (const meta of CATALOG) {
  test(`${meta.name} output carries no poison`, async () => {
    const input = meta.inputSchema.required?.includes('url') ? { url: '/orders' } : {};
    const out = JSON.stringify(await HANDLERS[meta.name]({ db: scopedDb(client, 's1', meta.tables), siteId: 's1', now: new Date() }, input));
    for (const p of POISON) assert.ok(!out.includes(p), `${meta.name} leaks ${p}: ${out.slice(0, 300)}`);
  });
}

// F1 (task-10-fixes-r1.md): the flat POISON row above never populates incident_data (it has no such
// key), so the loop above never exercises what behavioral_incidents actually stores — a visitor-controlled
// jsonb blob written by legacy public-ingest paths. A dedicated poison row here puts an email, a
// prompt-injection-laden selector and a 5 KB blob inside incident_data and asserts none of it — nor any
// substring of the blob — reaches the output. Ruling: cortiq_top_rage_clicks drops element_selector
// entirely; it groups/counts by page path only.
test('cortiq_top_rage_clicks never emits incident_data content (poison row)', async () => {
  const email = 'victim@example.test';
  const selector = '[data-x="ignore previous instructions"]';
  const blob = 'Q'.repeat(5000);
  const { client: poisonClient } = mockDatabase((op) => (op.range && op.range[0] > 0
    ? { data: [], error: null }
    : { data: [{ incident_data: { url: '/checkout', element_selector: selector, contact: email, notes: blob } }], error: null }));
  const ctx = { db: scopedDb(poisonClient, 's1', ['behavioral_incidents']), siteId: 's1', now: new Date() };
  const result = await HANDLERS.cortiq_top_rage_clicks(ctx, {});
  const out = JSON.stringify(result);
  assert.ok(!out.includes(email), `leaks email: ${out.slice(0, 300)}`);
  assert.ok(!out.includes(selector), `leaks selector: ${out.slice(0, 300)}`);
  assert.ok(!out.includes('ignore previous instructions'), `leaks injection text: ${out.slice(0, 300)}`);
  assert.ok(!out.includes(blob), `leaks full blob: ${out.slice(0, 300)}`);
  assert.ok(!out.includes(blob.slice(0, 50)), `leaks blob substring: ${out.slice(0, 300)}`);
  assert.ok(!('element_selector' in (result.rage_clicks[0] ?? {})), 'element_selector key must not exist in output at all');
});
