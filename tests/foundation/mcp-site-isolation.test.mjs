// F2 (task-9-fixes-r1.md, ruling 2): dynamic cross-site isolation test over every handler. Rows for
// site s1 and an "other site" s2 both exist in the mock; s2's rows carry a unique poison marker in
// every string field. The mock only ever drops s2 rows when the query actually scopes to s1 — by one
// of the three shapes ScopedDb can produce (eq site_id=s1; sites + eq id=s1; user_interactions +
// in(session_id, ids issued for s1)). A handler that forgets a filter leaks the s2 marker into its
// own JSON output, and/or issues an operation that doesn't match any of the three shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const S1 = 's1';
const S2 = 's2';
const MARK = 'POISON-OTHER-SITE';

// tracking_sessions.id (the scope's issued session id) deliberately doubles as every other table's
// row id below — the mock is generic across tables, same pattern as mcp-output-privacy.test.mjs, and
// the mock never inspects which table "owns" the id semantically, only the recorded filter shape.
const ROW_S1 = {
  id: 'row-s1', site_id: S1, session_id: 'row-s1',
  url: 'https://a.example.test/page', referrer: 'https://ref.example.test/',
  element_text: 'Button', element_tag: 'a', element_class: 'btn', element_id: 'cta',
  link_key: 'partner.example.test/offer', link_label: 'Offer', link_kind: 'link', click_count: 3,
  ai_platform: 'chatgpt', bot_type: 'GPTBot', bot_name: 'GPTBot', request_type: 'training',
  grid_x: 10, grid_y: 20, conversion_page: 'https://a.example.test/page', pages_viewed: ['https://a.example.test/page'],
  time_on_page: 5, duration_seconds: 30, page_views: 2, device_type: 'desktop',
  form_id: 'f1', form_type: 'contact', step_index: 0, step_name: 'Start',
  sessions_entered: 1, sessions_completed: 1, incident_count: 2, visitor_count: 1, step_number: 1,
  lcp: 1200, cls: 0.01, started_at: '2026-01-02T00:00:00Z', viewed_at: '2026-01-02T00:00:00Z',
  created_at: '2026-01-02T00:00:00Z', day: '2026-01-02', site_name: 'Site', funnel_id: 'fn1', drop_off_rate: 0.1,
  exit_page: true,
};
const ROW_S2 = Object.fromEntries(Object.entries(ROW_S1).map(([k, v]) => [
  k,
  // Keep numeric/boolean/date-ish fields plausible; mark every free-text field so a leak is unmistakable.
  typeof v === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(v) ? (k === 'site_id' ? S2 : (k === 'link_kind' ? v : MARK)) : v,
]));
ROW_S2.id = 'row-s2';
ROW_S2.session_id = 'row-s2';
ROW_S2.pages_viewed = [`https://${MARK}.example.test/`];

const SITE_S1 = { id: S1, site_name: 'Site', domain: 'a.example.test', created_at: null };
const SITE_S2 = { id: S2, site_name: MARK, domain: MARK, created_at: null };

function hasFilter(op, kind, column, pred) {
  return op.conditions.some((c) => c.op === kind && c.column === column && (pred ? pred(c.value) : true));
}

const shapes = [];
function resolve(op) {
  let rows;
  let shapeOk = false;
  if (op.table === 'sites') {
    if (hasFilter(op, 'eq', 'id', (v) => v === S1)) { rows = [SITE_S1]; shapeOk = true; }
    else rows = [SITE_S1, SITE_S2];
  } else if (op.table === 'user_interactions') {
    if (hasFilter(op, 'in', 'session_id', (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x === ROW_S1.id))) {
      rows = [ROW_S1];
      shapeOk = true;
    } else rows = [ROW_S1, ROW_S2];
  } else {
    if (hasFilter(op, 'eq', 'site_id', (v) => v === S1)) { rows = [ROW_S1]; shapeOk = true; }
    else rows = [ROW_S1, ROW_S2];
  }
  shapes.push({ table: op.table, shapeOk });
  if (op.range && op.range[0] > 0) return { data: [], error: null, count: 0 };
  return { data: rows, error: null, count: rows.length };
}

for (const meta of CATALOG) {
  test(`${meta.name} never leaks another site's data`, async () => {
    shapes.length = 0;
    const { client } = mockDatabase(resolve);
    const input = meta.inputSchema.required?.includes('url') ? { url: '/orders' } : {};
    const out = JSON.stringify(await HANDLERS[meta.name]({ db: scopedDb(client, S1, meta.tables), siteId: S1, now: new Date() }, input));
    assert.ok(!out.includes(MARK), `${meta.name} leaked the other site's marker: ${out.slice(0, 300)}`);
    assert.ok(!out.includes(S2), `${meta.name} leaked the other site's id: ${out.slice(0, 300)}`);
    for (const s of shapes) assert.ok(s.shapeOk, `${meta.name} issued an op on ${s.table} that matched none of the three allowed scoping shapes`);
  });
}
