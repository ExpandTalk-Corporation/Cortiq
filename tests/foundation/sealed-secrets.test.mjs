// tests/foundation/sealed-secrets.test.mjs
// Secrets that must be recovered later (GSC refresh tokens, HubSpot webhook secrets, Anthropic
// BYOK keys, Bing keys, company_integrations secrets) are stored AES-GCM sealed. The plaintext
// columns were dropped on 2026-12-10. These tests pin the format, the read/write paths, the drop
// migration and the rule that no code names a dropped plaintext column again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { isSealed, openSecret, sealSecret } from '../../supabase/functions/_shared/sealed-secret.ts';
import { gscRefreshToken, sealedGscRefreshToken } from '../../supabase/functions/_shared/gsc-credentials.ts';
import { loadHubSpotSecret, storeHubSpotSecret } from '../../supabase/functions/_shared/hubspot-secret.ts';
import { loadAnthropicKey, removeAnthropicKey, storeAnthropicKey } from '../../supabase/functions/_shared/anthropic-key-store.ts';
import { bingConnected, loadBingKey, removeBingKey, storeBingKey } from '../../supabase/functions/_shared/bing-key.ts';
import { openCompanyIntegrationSecrets, sealCompanyIntegrationSecrets } from '../../supabase/functions/_shared/company-integration-secrets.ts';
import { loadEdge } from './edge-harness.mjs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');

// Recording mock: `respond(op)` returns { data, error } for each awaited query.
function mockDb(respond) {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
    from(table) {
      const op = { table, type: 'select', columns: null, filters: [], payload: null };
      const q = {
        select(c) { if (op.type === 'select') op.columns = c; return q; },
        insert(p) { op.type = 'insert'; op.payload = p; return q; },
        update(p) { op.type = 'update'; op.payload = p; return q; },
        upsert(p) { op.type = 'upsert'; op.payload = p; return q; },
        delete() { op.type = 'delete'; return q; },
        eq(k, v) { op.filters.push(['eq', k, v]); return q; },
        is(k, v) { op.filters.push(['is', k, v]); return q; },
        not(k, o, v) { op.filters.push(['not', k, o, v]); return q; },
        or(s) { op.filters.push(['or', s]); return q; },
        limit() { return q; }, order() { return q; }, in() { return q; },
        single() { return q; }, maybeSingle() { return q; },
        then(yes, no) {
          calls.push(op);
          return Promise.resolve(respond(op) ?? { data: null, error: null }).then(yes, no);
        },
      };
      return q;
    },
  };
  return { client, calls };
}

// --- format -------------------------------------------------------------------------------

test('seal/open round trip; purpose and key are both bound', async () => {
  const sealed = await sealSecret('refresh-123', 'gsc-refresh-token', KEY);
  assert.ok(isSealed(sealed) && sealed.startsWith('v1:'));
  assert.doesNotMatch(sealed, /refresh-123/);
  assert.equal(await openSecret(sealed, 'gsc-refresh-token', KEY), 'refresh-123');
  await assert.rejects(openSecret(sealed, 'hubspot-webhook-secret', KEY));
  await assert.rejects(openSecret(sealed, 'gsc-refresh-token', OTHER_KEY));
  assert.notEqual(await sealSecret('refresh-123', 'gsc-refresh-token', KEY), sealed, 'random IV');
  await assert.rejects(sealSecret('x', 'gsc-refresh-token', ''), /32 bytes/);
});

// --- GSC ----------------------------------------------------------------------------------

test('GSC: only the sealed column is read; copying keeps it sealed', async () => {
  const sealed = await sealSecret('rt', 'gsc-refresh-token', KEY);
  assert.equal(await gscRefreshToken({ id: 'c', refresh_token_sealed: sealed }, KEY), 'rt');
  assert.equal(sealedGscRefreshToken({ id: 'c', refresh_token_sealed: sealed }), sealed);
  assert.equal(await gscRefreshToken({ id: 'c', refresh_token_sealed: null }, KEY), null);
  assert.equal(sealedGscRefreshToken({ id: 'c', refresh_token_sealed: 'plain' }), null);
  await assert.rejects(gscRefreshToken({ id: 'c', refresh_token_sealed: sealed }, OTHER_KEY), 'a sealed value that cannot be opened is an error');
});

// --- HubSpot ------------------------------------------------------------------------------

test('HubSpot: the secret is read from site_secrets only', async () => {
  const sealed = await sealSecret('hs', 'hubspot-webhook-secret', KEY);
  const { client, calls } = mockDb((op) => (op.table === 'site_secrets' ? { data: { hubspot_webhook_secret_sealed: sealed }, error: null } : null));
  assert.equal(await loadHubSpotSecret(client, 'site-1', KEY), 'hs');
  assert.deepEqual(calls.map((c) => [c.table, c.type]), [['site_secrets', 'select']]);
  assert.equal(await loadHubSpotSecret(mockDb(() => null).client, 'site-1', KEY), null);
});

test('HubSpot: storeHubSpotSecret seals and never writes plaintext anywhere', async () => {
  const { client, calls } = mockDb(() => null);
  await storeHubSpotSecret(client, 'site-1', 'brand-new', KEY);
  assert.ok(!JSON.stringify(calls).includes('brand-new'));
  await assert.rejects(storeHubSpotSecret(client, 'site-1', 'x', ''), 'no key, no store');
  const failing = mockDb(() => ({ data: null, error: { message: 'boom' } }));
  await assert.rejects(storeHubSpotSecret(failing.client, 'site-1', 'x', KEY), /Could not store/);
});

test('HubSpot _configure: owner-checked, stores sealed, never echoes the secret', async () => {
  const { client, calls } = mockDb((op) => (op.table === 'sites' && op.type === 'select' ? { data: { id: 'site-1' }, error: null } : null));
  const handler = loadEdge('hubspot-lead-webhook', client, { env: { SECRETS_SEAL_KEY: KEY } });
  const res = await handler(new Request('https://example.test/hubspot-lead-webhook', {
    method: 'POST',
    headers: { Authorization: 'Bearer user-jwt' },
    body: JSON.stringify({ _configure: true, site_id: 'site-1', secret: 'wizard-secret', quality_property: 'lead_quality' }),
  }));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { ok: true });
  assert.doesNotMatch(text, /wizard-secret/);
  const owner = calls.find((c) => c.table === 'sites' && c.type === 'select');
  assert.deepEqual(owner.filters, [['eq', 'id', 'site-1'], ['eq', 'user_id', 'user-1']]);
  const upsert = calls.find((c) => c.table === 'site_secrets' && c.type === 'upsert');
  assert.equal(await openSecret(upsert.payload.hubspot_webhook_secret_sealed, 'hubspot-webhook-secret', KEY), 'wizard-secret');
  assert.ok(!JSON.stringify(calls).includes('wizard-secret'), 'plaintext never reaches the database');
  const enable = calls.find((c) => c.table === 'sites' && c.type === 'update' && 'hubspot_lead_webhook_enabled' in c.payload);
  assert.deepEqual(enable.payload, { hubspot_quality_property: 'lead_quality', hubspot_lead_webhook_enabled: true });
});

test('HubSpot _configure: someone else\'s site is refused without a write', async () => {
  const { client, calls } = mockDb(() => null);
  const handler = loadEdge('hubspot-lead-webhook', client, { env: { SECRETS_SEAL_KEY: KEY } });
  const res = await handler(new Request('https://example.test/hubspot-lead-webhook', {
    method: 'POST', headers: { Authorization: 'Bearer user-jwt' },
    body: JSON.stringify({ _configure: true, site_id: 'site-2', secret: 's' }),
  }));
  assert.equal(res.status, 403);
  assert.equal(calls.some((c) => c.type !== 'select'), false);
});

// --- Anthropic ----------------------------------------------------------------------------

test('Anthropic: the sealed key is read with last4; store/remove never write plaintext', async () => {
  const sealed = await sealSecret('sk-ant-sealed-ABCD', 'anthropic-api-key', KEY);
  const { client, calls } = mockDb(() => ({ data: { anthropic_api_key_sealed: sealed, anthropic_api_key_last4: null, ai_model: 'm' }, error: null }));
  assert.deepEqual(await loadAnthropicKey(client, 'co-1', KEY), { key: 'sk-ant-sealed-ABCD', last4: 'ABCD', aiModel: 'm' });
  assert.equal(calls.length, 1);
  const none = mockDb(() => ({ data: { anthropic_api_key_sealed: null, anthropic_api_key_last4: null, ai_model: null }, error: null }));
  assert.deepEqual(await loadAnthropicKey(none.client, 'co-1', KEY), { key: null, last4: null, aiModel: null });

  const store = mockDb(() => null);
  await storeAnthropicKey(store.client, 'co-1', 'sk-ant-new-WXYZ', KEY);
  assert.ok(!JSON.stringify(store.calls).includes('sk-ant-new'));
  assert.equal(store.calls.length, 1);
  assert.equal(store.calls[0].payload.anthropic_api_key_last4, 'WXYZ');

  const rm = mockDb(() => null);
  await removeAnthropicKey(rm.client, 'co-1');
  assert.equal(rm.calls[0].payload.anthropic_api_key_sealed, null);
});

test('anthropic-key status returns only hasKey + last4', async () => {
  const sealed = await sealSecret('sk-ant-secret-9876', 'anthropic-api-key', KEY);
  const { client } = mockDb((op) => {
    if (op.table === 'sites') return { data: [{ id: 's' }], error: null };
    if (op.table === 'company_secrets') return { data: { anthropic_api_key_sealed: sealed, anthropic_api_key_last4: '9876', ai_model: null }, error: null };
    return { data: { id: 'co-1' }, error: null };
  });
  const handler = loadEdge('anthropic-key', client, { env: { SECRETS_SEAL_KEY: KEY } });
  const res = await handler(new Request('https://example.test/anthropic-key', {
    method: 'POST', headers: { Authorization: 'Bearer jwt' }, body: JSON.stringify({ action: 'status', companyId: 'co-1' }),
  }));
  const text = await res.text();
  assert.doesNotMatch(text, /sk-ant|v1:/);
  assert.deepEqual(JSON.parse(text), { hasKey: true, last4: '9876' });
});

// --- Bing ---------------------------------------------------------------------------------

test('Bing: the key is read from site_secrets only; store/remove never write plaintext', async () => {
  const sealed = await sealSecret('bing-sealed', 'bing-api-key', KEY);
  const read1 = mockDb((op) => (op.table === 'site_secrets' ? { data: { bing_api_key_sealed: sealed }, error: null } : null));
  assert.equal(await loadBingKey(read1.client, 'site-1', KEY), 'bing-sealed');
  assert.equal(read1.calls.some((c) => c.table === 'site_integrations'), false);

  const store = mockDb(() => null);
  await storeBingKey(store.client, 'site-1', 'bing-new-key', KEY);
  assert.ok(!JSON.stringify(store.calls).includes('bing-new-key'));
  const marker = store.calls.find((c) => c.table === 'site_integrations' && c.type === 'upsert');
  assert.deepEqual(marker.payload, { site_id: 'site-1', integration_type: 'bing_webmaster', is_active: true });
  await assert.rejects(storeBingKey(store.client, 'site-1', 'x', ''), 'no key, no store');

  const rm = mockDb(() => null);
  await removeBingKey(rm.client, 'site-1');
  assert.equal(rm.calls[0].payload.bing_api_key_sealed, null);
  assert.ok(rm.calls.some((c) => c.table === 'site_integrations' && c.type === 'delete'));

  const status = mockDb(() => ({ data: { is_active: true }, error: null }));
  assert.equal(await bingConnected(status.client, 'site-1'), true);
  assert.equal(status.calls[0].columns, 'is_active');
});

const bingCall = (handler, body) => handler(new Request('https://example.test/bing-webmaster-data', {
  method: 'POST', headers: { Authorization: 'Bearer user-jwt' }, body: JSON.stringify(body),
}));

test('bing-webmaster-data: owner check before anything; someone else\'s site is refused without a write', async () => {
  const { client, calls } = mockDb(() => null);
  const handler = loadEdge('bing-webmaster-data', client, { env: { SECRETS_SEAL_KEY: KEY } });
  const res = await bingCall(handler, { action: 'connect', site_id: 'site-2', api_key: 'k' });
  assert.equal(res.status, 403);
  const owner = calls.find((c) => c.table === 'sites');
  assert.deepEqual(owner.filters, [['eq', 'id', 'site-2'], ['eq', 'user_id', 'user-1']]);
  assert.equal(calls.some((c) => c.type !== 'select'), false);
  assert.match(read('supabase/config.toml'), /\[functions\.bing-webmaster-data\]\s*\nverify_jwt = true/);
});

test('bing-webmaster-data connect: checks the key with Bing, stores it sealed, never echoes it', async () => {
  const { client, calls } = mockDb((op) => (op.table === 'sites' ? { data: { id: 'site-1', domain: 'shop.test' }, error: null } : null));
  const seen = [];
  const fetch = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ d: [{ Url: 'https://shop.test/', IsVerified: true }] }), { status: 200 });
  };
  const handler = loadEdge('bing-webmaster-data', client, { env: { SECRETS_SEAL_KEY: KEY }, fetch });
  const res = await bingCall(handler, { action: 'connect', site_id: 'site-1', api_key: 'bing-secret-key' });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { connected: true });
  assert.doesNotMatch(text, /bing-secret-key/);
  assert.match(seen[0], /^https:\/\/ssl\.bing\.com\/webmaster\/api\.svc\/json\/GetUserSites\?/);
  assert.ok(!JSON.stringify(calls).includes('bing-secret-key'), 'plaintext never reaches the database');
  const upsert = calls.find((c) => c.table === 'site_secrets' && c.type === 'upsert');
  assert.equal(await openSecret(upsert.payload.bing_api_key_sealed, 'bing-api-key', KEY), 'bing-secret-key');
});

test('bing-webmaster-data connect: a key for an account where the site is not verified is not stored', async () => {
  const { client, calls } = mockDb((op) => (op.table === 'sites' ? { data: { id: 'site-1', domain: 'shop.test' }, error: null } : null));
  const fetch = async () => new Response(JSON.stringify({ d: [{ Url: 'https://other.test/', IsVerified: true }] }), { status: 200 });
  const handler = loadEdge('bing-webmaster-data', client, { env: { SECRETS_SEAL_KEY: KEY }, fetch });
  const res = await bingCall(handler, { action: 'connect', site_id: 'site-1', api_key: 'k' });
  assert.equal(res.status, 400);
  assert.equal(calls.some((c) => c.type !== 'select'), false);
});

test('bing-webmaster-data status/data: only connection state and Bing figures go back, never the key', async () => {
  const sealed = await sealSecret('bing-stored-key', 'bing-api-key', KEY);
  const { client } = mockDb((op) => {
    if (op.table === 'sites') return { data: { id: 'site-1', domain: 'shop.test' }, error: null };
    if (op.table === 'site_integrations') return { data: { is_active: true }, error: null };
    if (op.table === 'site_secrets') return { data: { bing_api_key_sealed: sealed }, error: null };
    return null;
  });
  const fetch = async (url) => {
    const u = String(url);
    if (u.includes('/GetQueryStats?')) {
      return new Response(JSON.stringify({ d: [
        { Query: 'a', Clicks: 3, Impressions: 30, AvgImpressionPosition: 2 },
        { Query: 'b', Clicks: 1, Impressions: 10, AvgImpressionPosition: 6 },
      ] }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  };
  const handler = loadEdge('bing-webmaster-data', client, { env: { SECRETS_SEAL_KEY: KEY }, fetch });
  assert.deepEqual(await (await bingCall(handler, { action: 'status', site_id: 'site-1' })).json(), { connected: true });
  const res = await bingCall(handler, { action: 'data', site_id: 'site-1' });
  const text = await res.text();
  assert.doesNotMatch(text, /bing-stored-key|v1:/);
  const body = JSON.parse(text);
  assert.equal(body.crawlStats, null, 'a failed Bing call is reported as missing, not estimated');
  assert.deepEqual(
    [body.searchPerformance.totalClicks, body.searchPerformance.totalImpressions, body.searchPerformance.averageCTR, body.searchPerformance.averagePosition],
    [4, 40, 10, 3],
  );
});

// --- company_integrations -----------------------------------------------------------------

test('company_integrations: secrets seal as one document', async () => {
  const secrets = { credentials: { api_key: 'ci-key' }, oauth_access_token: 'at', oauth_refresh_token: 'rt' };
  const sealed = await sealCompanyIntegrationSecrets(secrets, KEY);
  assert.match(sealed, /^v1:/);
  assert.doesNotMatch(sealed, /ci-key/);
  assert.deepEqual(await openCompanyIntegrationSecrets(sealed, KEY), secrets);
  await assert.rejects(openSecret(sealed, 'bing-api-key', KEY));
});

// --- SQL ----------------------------------------------------------------------------------

test('PostgreSQL: sealed columns are service-only and the drop migration refuses while plaintext remains', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text,
        api_key text UNIQUE NOT NULL DEFAULT md5(random()::text));
      CREATE TABLE public.sites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
        hubspot_webhook_secret text, google_ads_access_token text);
      CREATE TABLE public.site_google_credentials (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid,
        refresh_token text NOT NULL, access_token text, is_active boolean);
      GRANT SELECT (id, site_id, is_active) ON public.site_google_credentials TO authenticated;
      CREATE TABLE public.company_secrets (company_id uuid PRIMARY KEY, anthropic_api_key text, ai_model text, updated_at timestamptz);
      GRANT SELECT ON public.company_secrets TO authenticated;
      INSERT INTO public.companies (name, api_key) VALUES ('A', 'acct-key');
      INSERT INTO public.sites (id, hubspot_webhook_secret) VALUES ('22222222-2222-4222-8222-222222222222', 'hs');
      INSERT INTO public.site_google_credentials (refresh_token, access_token) VALUES ('rt', 'at');
      INSERT INTO public.company_secrets (company_id, anthropic_api_key) VALUES (gen_random_uuid(), 'sk-ant-xyz1');
    `);
    await db.exec(read('supabase/migrations/20261231200003_company_api_key_hash.sql'));
    await db.exec(read('supabase/migrations/20261231200004_sealed_secret_columns.sql'));

    const priv = await db.query(`SELECT
      has_column_privilege('authenticated', 'public.site_google_credentials', 'refresh_token_sealed', 'SELECT') AS gsc,
      has_table_privilege('authenticated', 'public.site_secrets', 'SELECT') AS hs,
      has_table_privilege('anon', 'public.site_secrets', 'SELECT') AS hs_anon,
      has_table_privilege('authenticated', 'public.company_secrets', 'SELECT') AS anth,
      has_table_privilege('service_role', 'public.site_secrets', 'SELECT') AS svc`);
    assert.deepEqual(priv.rows[0], { gsc: false, hs: false, hs_anon: false, anth: false, svc: true });
    const last4 = await db.query(`SELECT anthropic_api_key_last4 FROM company_secrets`);
    assert.equal(last4.rows[0].anthropic_api_key_last4, 'xyz1');
    await assert.rejects(db.exec(`UPDATE site_google_credentials SET refresh_token_sealed = 'plain'`), /refresh_token_sealed_format/);
    const ads = await db.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'sites' AND column_name = 'google_ads_access_token'`);
    assert.equal(ads.rows[0].n, 0);

    const drop = read('supabase/migrations/20261231200010_drop_plaintext_secrets.sql');
    await assert.rejects(db.exec(drop), /still have a plaintext api_key/);

    await db.exec(`
      UPDATE companies SET api_key = NULL;
      UPDATE site_google_credentials SET refresh_token_sealed = 'v1:AAAA', refresh_token = NULL, access_token = NULL;
      INSERT INTO site_secrets (site_id, hubspot_webhook_secret_sealed) VALUES ('22222222-2222-4222-8222-222222222222', 'v1:BBBB');
      UPDATE sites SET hubspot_webhook_secret = NULL;
      UPDATE company_secrets SET anthropic_api_key_sealed = 'v1:CCCC', anthropic_api_key = NULL;
    `);
    await db.exec(drop);
    const left = await db.query(`SELECT table_name, column_name FROM information_schema.columns
      WHERE (table_name, column_name) IN (('companies','api_key'), ('site_google_credentials','refresh_token'),
        ('site_google_credentials','access_token'), ('sites','hubspot_webhook_secret'), ('company_secrets','anthropic_api_key'))`);
    assert.deepEqual(left.rows, []);
    const hash = await db.query(`SELECT api_key_hash FROM companies`);
    assert.match(hash.rows[0].api_key_hash, /^[0-9a-f]{64}$/);
  } finally {
    await db.close();
  }
});

// --- static boundaries --------------------------------------------------------------------

const SECRET_MODULES = [
  '_shared/gsc-credentials.ts',
  '_shared/hubspot-secret.ts',
  '_shared/anthropic-key-store.ts',
  '_shared/account-key.ts',
  '_shared/bing-key.ts',
  '_shared/company-integration-secrets.ts',
];

function functionSources() {
  const dir = new URL('supabase/functions/', root);
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(new URL(rel, dir), { withFileTypes: true })) {
      const path = rel + e.name;
      if (e.isDirectory()) {
        if (path === 'analytics-content' || path === 'sitekit-sync') continue; // owned by other tasks
        walk(path + '/');
      } else if (/\.(ts|js|mjs)$/.test(e.name)) {
        out.push([path, read(`supabase/functions/${path}`)]);
      }
    }
  };
  walk('');
  return out;
}

test('no function names a dropped plaintext secret column', () => {
  const offenders = [];
  for (const [path, src] of functionSources()) {
    const code = src.replace(/^\s*\/\/.*$/gm, '');
    if (/\bhubspot_webhook_secret\b(?!_)/.test(code)) offenders.push(`${path}: hubspot_webhook_secret`);
    if (/\banthropic_api_key\b(?!_)/.test(code)) offenders.push(`${path}: anthropic_api_key`);
    if (/site_google_credentials/.test(code) && /['"`,\s](refresh_token|access_token)['"`,:\s]/.test(code.replace(/refresh_token_sealed/g, ''))) {
      // Google's own token responses also say refresh_token/access_token; only DB columns matter.
      const dbUse = /\.(select|update|insert|upsert)\([^)]*\b(refresh_token|access_token)\b(?!_)/s.test(code.replace(/refresh_token_sealed/g, ''));
      if (dbUse) offenders.push(`${path}: GSC token column`);
    }
    if (/google_ads_access_token/.test(code)) offenders.push(`${path}: google_ads_access_token`);
    if (/\bencrypted_credentials\b/.test(code)) offenders.push(`${path}: encrypted_credentials`);
    // The sealed company_integrations document keeps these as JSON field names.
    if (path !== '_shared/company-integration-secrets.ts' && /\boauth_(access|refresh)_token\b/.test(code)) offenders.push(`${path}: company_integrations OAuth token`);
    if (/\bmeta_access_token\b/.test(code)) offenders.push(`${path}: meta_access_token`);
    if (/\bshare_token\b(?!_)/.test(code)) offenders.push(`${path}: share_token (store share_token_hash)`);
    if (/from\('canary_hits'\)[\s\S]{0,300}?\btoken\s*:/.test(code)) offenders.push(`${path}: canary_hits.token (store token_hash)`);
  }
  assert.deepEqual(offenders, []);
});

test('GSC functions select and write only the sealed token column', () => {
  for (const fn of ['gsc-sync', 'gsc-link-property', 'gsc-oauth-callback']) {
    const src = read(`supabase/functions/${fn}/index.ts`).replace(/refresh_token_sealed/g, 'SEALED');
    for (const m of src.matchAll(/from\('site_google_credentials'\)[\s\S]{0,400}?;/g)) {
      assert.doesNotMatch(m[0], /\b(refresh_token|access_token)\b\s*[:,'"]/, `${fn}: ${m[0].slice(0, 120)}`);
    }
  }
});

test('the browser never reads or writes a secret column', () => {
  const wizard = read('src/components/dashboard/HubSpotIntegrationWizard.tsx');
  assert.doesNotMatch(wizard, /hubspot_webhook_secret|webhook_secret:/);
  assert.match(wizard, /_configure:\s*true/);
  const offenders = [];
  const walk = (rel) => {
    for (const e of readdirSync(new URL(rel, root), { withFileTypes: true })) {
      const path = rel + e.name;
      if (e.isDirectory()) walk(path + '/');
      else if (/\.(ts|tsx)$/.test(e.name) && path !== 'src/integrations/supabase/types.ts') {
        const src = read(path);
        if (/hubspot_webhook_secret|anthropic_api_key(?!_last4)|refresh_token_sealed|site_secrets|google_ads_access_token|encrypted_credentials|bing_api_key_sealed|secrets_sealed|oauth_(access|refresh)_token|meta_access_token|share_token\b(?!_)|share_token_hash/.test(src)) offenders.push(path);
      }
    }
  };
  walk('src/');
  assert.deepEqual(offenders, []);
});

test('the secret-handling code never passes a secret value to console', () => {
  const files = [...SECRET_MODULES, '_shared/sealed-secret.ts', 'hubspot-lead-webhook/index.ts',
    'anthropic-key/index.ts', 'gsc-sync/index.ts', 'gsc-link-property/index.ts', 'gsc-oauth-callback/index.ts',
    '_shared/company-integration-secrets.ts', 'bing-webmaster-data/index.ts', 'tracking-check-start/index.ts',
    'tracking-check-report/index.ts', 'canary-tracker/index.ts', 'agent-telemetry/index.ts', '_shared/token-hash.ts',
    '_shared/redact-attributes.ts'];
  const offenders = [];
  for (const path of files) {
    const src = read(`supabase/functions/${path}`);
    for (const m of src.matchAll(/console\.(log|error|warn|info|debug)\(([^;]*)\);/g)) {
      const args = m[2].replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '');
      if (/\b(secret|newSecret|sealed|upgrade|plain|value|key|trimmed|refreshToken|accessToken|tokens|body|rawBody)\b/.test(args)) {
        offenders.push(`${path}: ${m[0].slice(0, 100)}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
