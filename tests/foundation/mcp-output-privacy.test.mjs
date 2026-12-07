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
