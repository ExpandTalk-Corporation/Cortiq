// Conversions on sites with their own consent tool: what the server accepts as the visitor's choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { parseReportedConsent, readSessionConsentRow } from '../../supabase/functions/_shared/external-consent.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const choice = { source: 'cookiebot', analytics: true, marketing: true };
const FUTURE = '2099-01-01T00:00:00Z';

// A database that keeps the reported choice, as record_session_consent_signal does.
function world({ banner = null, rpcError = null } = {}) {
  const state = { signal: null };
  const db = mockDatabase((op) => {
    if (op.table === 'sites') return { data: { id: SITE, is_active: true, tracking_mode: 'full' }, error: null };
    if (op.table === 'cookie_consents') return { data: banner, error: null };
    if (op.table === 'session_consent_signals') return { data: state.signal, error: null };
    if (op.table === 'unified_visitors') return { data: { gclid: 'click', click_id_consent_given: true }, error: null };
    return { data: { id: 'row' }, error: null };
  }, async (name, a) => {
    if (name === 'record_session_consent_signal') {
      if (rpcError) return { data: null, error: rpcError };
      state.signal = { analytics: a.p_analytics, marketing: a.p_marketing, gpc_signal: a.p_gpc, expires_at: FUTURE, updated_at: '2027-01-02T10:00:00Z' };
      state.args = a;
    }
    return { data: name === 'resolve_site_by_domain' ? SITE : true, error: null };
  });
  const post = (fn, body, headers = {}) => loadEdge(fn, db.client)(new Request('https://fn.test/', { method: 'POST', body: JSON.stringify(body), headers }));
  return { ...db, state, post };
}
const conversion = { siteId: SITE, sessionId: 's1', visitorId: 'v', hashedEmail: 'a'.repeat(64) };
const inserted = (w) => w.calls.find((c) => c.table === 'conversion_events' && c.type === 'insert')?.payload;

test('a conversion with the other tool\'s yes is stored with its ad click', async () => {
  const w = world();
  assert.equal((await w.post('record-conversion', { ...conversion, externalConsent: choice })).status, 200);
  assert.equal(inserted(w).gclid, 'click');
  assert.equal(inserted(w).upload_status, 'pending');
});

test('analytics only, GPC and a missing or unclear report', async () => {
  let w = world();
  await w.post('record-conversion', { ...conversion, externalConsent: { ...choice, marketing: false } });
  assert.equal(inserted(w).gclid, null);
  assert.equal(inserted(w).hashed_email, null);
  w = world();
  await w.post('record-conversion', { ...conversion, externalConsent: choice }, { 'sec-gpc': '1' });
  assert.equal(inserted(w).gclid, null);
  for (const bad of [undefined, true, [], { ...choice, source: 'made-up' }, { ...choice, analytics: 'true' }, { ...choice, analytics: false }]) {
    w = world();
    assert.equal((await w.post('record-conversion', { ...conversion, externalConsent: bad })).status, 403);
    assert.equal(inserted(w), undefined);
  }
  w = world({ rpcError: { code: 'XX000' } });
  assert.equal((await w.post('record-conversion', { ...conversion, externalConsent: choice })).status, 403);
});

const row = async (own, other) => (await readSessionConsentRow(mockDatabase((op) => ({ data: op.table === 'cookie_consents' ? own : other, error: null })).client, SITE, 's1')).data;
const own = (a, m, at = '2027-01-02T09:00:00Z') => ({ consent_given: a || m, consent_types: { analytics: a, marketing: m }, expires_at: FUTURE, updated_at: at });
const other = (a, m, at = '2027-01-02T10:00:00Z') => ({ analytics: a, marketing: m, gpc_signal: false, expires_at: FUTURE, updated_at: at });

test('a yes from another tool never lifts the banner\'s no; a later no wins', async () => {
  assert.deepEqual((await row(own(false, false), other(true, true))).consent_types, { analytics: false, marketing: false });
  assert.deepEqual((await row(own(true, true), other(false, false))).consent_types, { analytics: false, marketing: false });
  assert.deepEqual((await row(own(true, true), other(true, false))).consent_types, { analytics: true, marketing: false });
  assert.deepEqual((await row(own(true, true, '2027-01-02T11:00:00Z'), other(false, false))).consent_types, { analytics: true, marketing: true });
  assert.equal(await row(null, null), null);
});

test('a withdrawal goes to store-consent as an update and never to the banner ledger', async () => {
  const w = world();
  const res = await w.post('store-consent', { site_id: SITE, session_id: 's1', consent_types: { analytics: false, marketing: false }, external_consent: { ...choice, analytics: false, marketing: false } }, { Origin: 'https://site.test' });
  assert.equal(res.status, 200);
  assert.equal(w.state.args.p_update_only, true);
  assert.equal(w.calls.some((c) => c.type !== 'select'), false);
  assert.equal(parseReportedConsent({ ...choice, analytics: false }).marketing, false);
});
