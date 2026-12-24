// BLOCKS-LAUNCH test 1 (plan 1b): the token itself is limited by the database, through the real PostgREST and
// WITHOUT any site filter on the request. The other half (tools never leak) is isolation.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { skip, call, sql, API, ANON_KEY, JWT_SECRET } from './env.mjs';
import { KEYS, KEY_IDS, SITES } from './fixtures.mjs';
import { signMcpToken } from '../../supabase/functions/_shared/mcp/mint.ts';

const OWNER_A = '00000000-0000-4000-a000-00000000000a';
const claims = { sub: OWNER_A, site: SITES.A1, keyId: '00000000-0000-4000-c000-000000000001' };
const SITE_TABLES = ['tracking_sessions', 'page_views', 'ai_agent_sessions', 'ai_agent_journey_steps', 'ai_bot_traffic',
  'ai_search_traffic', 'behavioral_incidents', 'heatmap_data', 'link_click_counts', 'web_vitals', 'form_sessions', 'funnels', 'conversion_events'];

const rest = async (path, token, init = {}) => {
  const res = await fetch(`${API}/rest/v1/${path}`, { ...init, headers: { apikey: ANON_KEY, authorization: `Bearer ${token}`,
    'content-type': 'application/json', prefer: 'return=representation' } });
  return { status: res.status, json: await res.json().catch(() => null) };
};
/** A dashboard session as GoTrue signs it: same secret, no cortiq_site claim. */
function dashboardToken() {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ role: 'authenticated', aud: 'authenticated', sub: OWNER_A, iat: now, exp: now + 60 })}`;
  return `${body}.${createHmac('sha256', JWT_SECRET).update(body).digest('base64url')}`;
}

test('a token for A1 reads only A1 in every table, with no filter in the request', { skip }, async () => {
  const token = await signMcpToken(JWT_SECRET, claims);
  for (const t of SITE_TABLES) {
    const r = await rest(`${t}?select=site_id`, token);
    assert.equal(r.status, 200, `${t}: ${JSON.stringify(r.json)}`);
    assert.ok(r.json.length >= 1, `${t} returned nothing`);
    assert.deepEqual([...new Set(r.json.map((x) => x.site_id))], [SITES.A1], t);
  }
  assert.deepEqual((await rest('sites?select=id', token)).json, [{ id: SITES.A1 }]);
  const clicks = (await rest('user_interactions?select=element_tag', token)).json;
  assert.deepEqual([...new Set(clicks.map((x) => x.element_tag))], ['button']);
});

test('the same owner without the claim (a dashboard session) still sees both sites', { skip }, async () => {
  for (const t of SITE_TABLES) {
    const r = await rest(`${t}?select=site_id`, dashboardToken());
    assert.deepEqual([...new Set(r.json.map((x) => x.site_id))].sort(), [SITES.A1, SITES.A2], t);
  }
});

test('a token writes nothing', { skip }, async () => {
  const token = await signMcpToken(JWT_SECRET, claims);
  const post = await rest('page_views', token, { method: 'POST', body: JSON.stringify({ site_id: SITES.A1, url: 'https://a1.example.test/written' }) });
  assert.ok([401, 403].includes(post.status), String(post.status));
  const patch = await rest(`sites?id=eq.${SITES.A1}`, token, { method: 'PATCH', body: JSON.stringify({ site_name: 'changed' }) });
  assert.deepEqual(patch.json, []);
  assert.equal(await sql(`SELECT site_name FROM public.sites WHERE id = '${SITES.A1}'`), 'Site A1');
});

test('an expired token and one signed with another secret are refused', { skip }, async () => {
  for (const token of [await signMcpToken(JWT_SECRET, claims, new Date(Date.now() - 3600_000)), await signMcpToken('x'.repeat(40), claims)]) {
    assert.equal((await rest('sites?select=id', token)).status, 401);
  }
});

test('public-api: the key reads its own site in every endpoint', { skip }, async () => {
  const get = async (path) => {
    const res = await fetch(`${API}/functions/v1/public-api/${path}`, { headers: { authorization: `Bearer ${KEYS.A1_RECORDS}` } });
    return { status: res.status, text: await res.text() };
  };
  for (const resource of ['visits', 'pages', 'agents', 'conversions', 'heatmaps']) {
    const r = await get(`sites/${SITES.A1}/${resource}?date_from=2000-01-01`);
    assert.equal(r.status, 200, `${resource}: ${r.text.slice(0, 200)}`);
    const rows = JSON.parse(r.text);
    assert.ok(rows.length >= 1, `${resource} returned nothing`);
    assert.deepEqual([...new Set(rows.map((x) => x.site_id))], [SITES.A1], resource);
  }
  assert.deepEqual(JSON.parse((await get('sites')).text).map((s) => s.id), [SITES.A1]);
  assert.equal((await get(`sites/${SITES.A2}/pages`)).status, 403);
});

test('calls are audited, and a revoked key stops at the next call', { skip }, async () => {
  const id = KEY_IDS.A1_RECORDS;
  const ok = await call(KEYS.A1_RECORDS, 'cortiq_web_vitals', { since: '2000-01-01' });
  assert.ok(ok.text.includes('/pricing'), ok.text.slice(0, 200));
  assert.equal(await sql(`SELECT count(*) > 0 FROM public.mcp_tool_calls WHERE api_key_id = '${id}' AND outcome = 'ok'`), 't');
  await sql(`UPDATE public.api_keys SET is_active = false WHERE id = '${id}'`);
  try {
    assert.equal(await sql(`SELECT public.mcp_mint_subject('${id}', '${SITES.A1}') IS NULL`), 't');
    assert.equal((await call(KEYS.A1_RECORDS, 'cortiq_web_vitals', { since: '2000-01-01' })).status, 401);
  } finally {
    await sql(`UPDATE public.api_keys SET is_active = true WHERE id = '${id}'`);
  }
});
