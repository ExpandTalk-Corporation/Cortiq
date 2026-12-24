// The customer's Off and GPC reach hubspot-lead-webhook and the visit link in agent-telemetry (2026-12-24).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { sealSecret } from '../../supabase/functions/_shared/sealed-secret.ts';
import { resetPolicyCache } from '../../supabase/functions/_shared/jurisdiction-edge.ts';
import { applySessionLink } from '../../supabase/functions/_shared/agent-session-link.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SEAL = Buffer.alloc(32, 7).toString('base64');
const SECRET = 'hubspot-secret';
const sealed = await sealSecret(SECRET, 'hubspot-webhook-secret', SEAL);
const policy = (tighten) => ({ profile: null, tighten, exceptions: [], testSite: false });
const LEDGER = { consent_given: true, consent_types: { analytics: true, marketing: true }, gpc_signal: false, expires_at: '2099-01-01T00:00:00Z' };

beforeEach(resetPolicyCache);

// ── hubspot-lead-webhook ──
async function lead({ tighten = {}, event = { propertyName: 'lead_quality', propertyValue: 'Qualified', email: 'a@example.test' } } = {}) {
  const rpcs = [];
  const d = mockDatabase((op) => {
    if (op.table === 'sites') return { data: { id: SITE, hubspot_quality_property: 'lead_quality', reported_channel_hubspot_property: 'source', reported_channel_hubspot_map: {}, reported_channel_policy_version: 'v1' }, error: null };
    if (op.table === 'site_secrets') return { data: { hubspot_webhook_secret_sealed: sealed }, error: null };
    if (op.table === 'cookie_consents') return { data: op.columns.includes('session_id') ? [] : LEDGER, error: null };
    if (op.table === 'conversion_events' && op.type === 'select') return { data: [{ id: 'ce-1', gclid: null, form_data: { tracking_session_id: 's-1' } }], error: null };
    if (op.table === 'conversion_events' && op.type === 'update') return { data: [{ id: 'ce-1' }], error: null };
    return { data: null, error: null };
  }, async (name, args) => {
    rpcs.push({ name, args });
    return { data: name === 'get_site_jurisdiction' ? policy(tighten) : 1, error: null };
  });
  const body = JSON.stringify([event]);
  const signature = createHash('sha256').update((SECRET + body).toLowerCase().trim()).digest('hex');
  const res = await loadEdge('hubspot-lead-webhook', d.client, { env: { SECRETS_SEAL_KEY: SEAL, JURISDICTION_ENFORCE: '' } })(
    new Request(`https://fn.test/x?site_id=${SITE}`, { method: 'POST', body, headers: { 'x-hubspot-signature': signature } }));
  return { status: res.status, body: await res.json(), rpcs, updates: d.calls.filter((c) => c.type === 'update') };
}

test('hubspot-lead-webhook: Off for conversions stores nothing, answers 200 and is logged as applied', async () => {
  const r = await lead({ tighten: { conversion: 'off' } });
  assert.equal(r.status, 200);
  assert.equal(r.updates.length, 0);
  assert.equal(r.body.skipped, 'jurisdiction');
  const [log] = r.rpcs.filter((c) => c.name === 'log_jurisdiction_decision');
  assert.deepEqual([log.args.p_fn, log.args.p_purpose, log.args.p_reason, log.args.p_enforced], ['hubspot-lead-webhook', 'conversion', 'customer_off', true]);
});

test('hubspot-lead-webhook: Off covers the self-reported source too', async () => {
  const event = { propertyName: 'source', propertyValue: 'Google', email: 'a@example.test' };
  const applied = (r) => r.rpcs.filter((c) => c.name === 'apply_reported_channel_hubspot').length;
  assert.equal(applied(await lead({ tighten: { conversion: 'off' }, event })), 0);
  resetPolicyCache();
  assert.equal(applied(await lead({ event })), 1);
});

test('hubspot-lead-webhook: without Off, or with another purpose Off, the lead is classified', async () => {
  for (const tighten of [{}, { statistics: 'off' }]) {
    resetPolicyCache();
    const r = await lead({ tighten });
    assert.equal(r.updates.length, 1, JSON.stringify(tighten));
    assert.equal(r.body.skipped, undefined);
  }
});

// ── agent-telemetry ──
async function spans(list, { tighten = {}, ledger = LEDGER, known = ['visit-1'], fail = null } = {}) {
  const d = mockDatabase((op) => {
    if (op.table === fail) return { data: null, error: { message: 'timeout' } };
    if (op.table === 'companies') return { data: { id: COMPANY, is_active: true }, error: null };
    if (op.table === 'sites') return { data: [{ id: SITE }], error: null };
    if (op.table === 'tracking_sessions') {
      const ids = op.conditions.find((c) => c.op === 'in' && c.column === 'session_id').value;
      return { data: known.filter((k) => ids.includes(k)).map((session_id) => ({ session_id, site_id: SITE })), error: null };
    }
    if (op.table === 'cookie_consents') return { data: ledger, error: null };
    return { data: null, error: null };
  }, async (name) => ({ data: name === 'get_site_jurisdiction' ? policy(tighten) : null, error: null }));
  const res = await loadEdge('agent-telemetry', d.client, { env: { JURISDICTION_ENFORCE: '' } })(new Request('https://fn.test/x', {
    method: 'POST', headers: { Authorization: 'Bearer key' }, body: JSON.stringify({ spans: list }),
  }));
  assert.equal(res.status, 200);
  const scoped = d.calls.filter((c) => c.table === 'tracking_sessions');
  for (const c of scoped) assert.ok(c.conditions.some((x) => x.column === 'site_id' && x.op === 'in'), 'the visit lookup is limited to the account\'s own sites');
  return d.calls.find((c) => c.table === 'agent_spans').payload;
}
const span = (extra = {}) => ({ trace_id: 't', span_id: 's', name: 'chat', start_time: '2026-12-24T10:00:00Z', web_session_id: 'visit-1', ...extra });

test('agent-telemetry: a known visit without objections keeps its link', async () => {
  assert.equal((await spans([span()]))[0].web_session_id, 'visit-1');
});

test('agent-telemetry: GPC, a refusal, Off or a failed lookup removes the link and keeps the span', async () => {
  const cases = {
    gpc: { ledger: { ...LEDGER, gpc_signal: true } },
    refused: { ledger: { ...LEDGER, consent_given: false } },
    offStatistics: { tighten: { statistics: 'off' } },
    offConversion: { tighten: { conversion: 'off' } },
    unknownVisit: { known: [] },
    failedLookup: { fail: 'tracking_sessions' },
  };
  for (const [name, opts] of Object.entries(cases)) {
    resetPolicyCache();
    const [row] = await spans([span({ conversation_id: 'visit-1', attributes: { 'cortiq.web_session_id': 'visit-1', 'gen_ai.conversation_id': 'visit-1', k: 1 } })], opts);
    assert.equal(row.span_name, 'chat', name);
    assert.doesNotMatch(JSON.stringify(row), /visit-1/, name);
    assert.equal(row.attributes.k, 1, name);
  }
});

test('agent-telemetry: the customer\'s own conversation id is kept when it is not a visit', async () => {
  const [row] = await spans([{ ...span({ conversation_id: 'conv-9' }), web_session_id: undefined }]);
  assert.equal(row.web_session_id, null);
  assert.equal(row.gen_ai_conversation_id, 'conv-9');
});

test('applySessionLink: a conversation id that is a refused visit is removed', () => {
  const s = { web_session_id: 'v', web_session_explicit: false, gen_ai_conversation_id: 'v', attributes: {} };
  assert.equal(applySessionLink(s, new Map([['v', 'refused']])).gen_ai_conversation_id, null);
  assert.equal(applySessionLink(s, new Map([['v', 'allowed']])).web_session_id, 'v');
});
