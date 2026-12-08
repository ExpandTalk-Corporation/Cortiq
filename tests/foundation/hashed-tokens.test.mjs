// tests/foundation/hashed-tokens.test.mjs
// Tokens that are only compared (Tracking Check share links, canary tokens) are stored as their
// SHA-256 hex; credentials in agent-telemetry span attributes are replaced by 'sha256:' + hex.
// The JS hash must equal the SQL backfill, and migration 20261231000009 + the after-sealing drop
// 20261231900002 must keep every link working while removing the plaintext.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { tokenHash } from '../../supabase/functions/_shared/token-hash.ts';
import { isSensitiveAttribute, redactAttributes } from '../../supabase/functions/_shared/redact-attributes.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

test('tokenHash is SHA-256 lowercase hex of the UTF-8 token', async () => {
  assert.equal(await tokenHash('abc'), sha('abc'));
  assert.equal(await tokenHash('åäö-token'), sha('åäö-token'));
  assert.match(await tokenHash(''), /^[0-9a-f]{64}$/);
});

test('isSensitiveAttribute: credential keys match, token counts and similar names do not', () => {
  for (const k of ['http.request.header.authorization', 'api_key', 'apiKey', 'x-api-key', 'openai.apikey', 'db.password',
    'session.token', 'client_secret', 'http.request.header.cookie', 'bearer', 'aws.credentials', 'refreshToken']) {
    assert.equal(isSensitiveAttribute(k), true, k);
  }
  for (const k of ['gen_ai.usage.input_tokens', 'llm.token_count.total', 'tokens', 'author', 'keyboard', 'api.version',
    'http.method', 'monkey']) {
    assert.equal(isSensitiveAttribute(k), false, k);
  }
});

test('redactAttributes hashes sensitive values (nested too) and keeps everything else', async () => {
  const out = await redactAttributes({
    'http.request.header.authorization': 'Bearer sk-live-123',
    'gen_ai.usage.input_tokens': 42,
    nested: { apiKey: 'k-1', model: 'm' },
    'db.password': null,
    list: [1, 2],
  });
  assert.deepEqual(out, {
    'http.request.header.authorization': `sha256:${sha('Bearer sk-live-123')}`,
    'gen_ai.usage.input_tokens': 42,
    nested: { apiKey: `sha256:${sha('k-1')}`, model: 'm' },
    'db.password': null,
    list: [1, 2],
  });
  assert.deepEqual(await redactAttributes(null), {});
  assert.deepEqual(await redactAttributes({ secret: { a: 1 } }), { secret: `sha256:${sha(JSON.stringify({ a: 1 }))}` });
});

test('PostgreSQL: 20261231000009 hashes, seals-to-be and redacts; the drop refuses until plaintext is gone', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.site_secrets (site_id uuid PRIMARY KEY, updated_at timestamptz);
      CREATE TABLE public.site_integrations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid,
        integration_type text, encrypted_credentials text NOT NULL, is_active boolean);
      GRANT ALL ON public.site_integrations TO authenticated;
      CREATE TABLE public.company_integrations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid,
        integration_type text, credentials jsonb NOT NULL DEFAULT '{}', oauth_access_token text, oauth_refresh_token text,
        token_expires_at timestamptz, oauth_scopes text[], account_metadata jsonb, status text, error_message text,
        last_synced_at timestamptz, created_by uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz);
      GRANT ALL ON public.company_integrations TO authenticated;
      CREATE TABLE public.remarketing_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), meta_access_token text);
      CREATE TABLE public.tracking_check_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), share_token text UNIQUE,
        share_expires_at timestamptz);
      ALTER TABLE public.tracking_check_runs
        ADD CONSTRAINT tracking_check_runs_share_expiry CHECK (share_token IS NULL OR share_expires_at IS NOT NULL);
      GRANT SELECT (id, share_token, share_expires_at) ON public.tracking_check_runs TO authenticated;
      CREATE TABLE public.canary_hits (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token text NOT NULL);
      CREATE INDEX canary_hits_token_idx ON public.canary_hits(token);
      CREATE TABLE public.agent_spans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attributes jsonb, resource_attributes jsonb);

      INSERT INTO site_integrations (site_id, integration_type, encrypted_credentials, is_active)
        VALUES ('11111111-1111-4111-8111-111111111111', 'bing_webmaster', 'bing-plain', true);
      INSERT INTO company_integrations (integration_type, credentials, oauth_refresh_token) VALUES ('x', '{"k":"v"}', 'rt');
      INSERT INTO tracking_check_runs (share_token, share_expires_at) VALUES ('share-tok', now() + interval '7 days'), (null, null);
      INSERT INTO canary_hits (token) VALUES ('canary-tok');
      INSERT INTO agent_spans (attributes, resource_attributes) VALUES
        ('{"http.request.header.authorization":"Bearer x","gen_ai.usage.input_tokens":5,"llm.token_count.total":7,"apiKey":"k"}', '{"service.name":"s"}'),
        ('[]', '{"api_key":"untouched-not-object-row"}');
    `);
    await db.exec(read('supabase/migrations/20261231000009_sealed_secrets_2.sql'));

    const share = await db.query(`SELECT share_token_hash FROM tracking_check_runs WHERE share_token = 'share-tok'`);
    assert.equal(share.rows[0].share_token_hash, sha('share-tok'), 'SQL backfill equals tokenHash()');
    const canary = await db.query(`SELECT token_hash FROM canary_hits`);
    assert.equal(canary.rows[0].token_hash, sha('canary-tok'));

    const spans = await db.query(`SELECT attributes, resource_attributes FROM agent_spans ORDER BY jsonb_typeof(attributes) DESC`);
    assert.deepEqual(spans.rows[0].attributes, {
      'http.request.header.authorization': `sha256:${sha('Bearer x')}`,
      'gen_ai.usage.input_tokens': 5,
      'llm.token_count.total': 7,
      apiKey: `sha256:${sha('k')}`,
    });
    assert.deepEqual(spans.rows[0].resource_attributes, { 'service.name': 's' });
    assert.deepEqual(await redactAttributes({ 'http.request.header.authorization': 'Bearer x', apiKey: 'k' }),
      { 'http.request.header.authorization': `sha256:${sha('Bearer x')}`, apiKey: `sha256:${sha('k')}` }, 'JS and SQL agree');

    const priv = await db.query(`SELECT
      has_table_privilege('authenticated', 'public.site_integrations', 'SELECT') AS si,
      has_column_privilege('authenticated', 'public.company_integrations', 'oauth_refresh_token', 'SELECT') AS ci_secret,
      has_column_privilege('authenticated', 'public.company_integrations', 'secrets_sealed', 'SELECT') AS ci_sealed,
      has_column_privilege('authenticated', 'public.company_integrations', 'status', 'SELECT') AS ci_status,
      has_table_privilege('authenticated', 'public.company_integrations', 'UPDATE') AS ci_write,
      has_column_privilege('authenticated', 'public.tracking_check_runs', 'share_token', 'SELECT') AS share_plain,
      has_column_privilege('authenticated', 'public.tracking_check_runs', 'share_expires_at', 'SELECT') AS share_exp`);
    assert.deepEqual(priv.rows[0], { si: false, ci_secret: false, ci_sealed: false, ci_status: true, ci_write: false, share_plain: false, share_exp: true });

    const meta = await db.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'remarketing_settings' AND column_name = 'meta_access_token'`);
    assert.equal(meta.rows[0].n, 0);
    await db.exec(`INSERT INTO site_secrets (site_id) VALUES (gen_random_uuid())`);
    await assert.rejects(db.exec(`UPDATE site_secrets SET bing_api_key_sealed = 'plain'`), /bing_api_key_sealed_format/);
    await assert.rejects(db.exec(`UPDATE company_integrations SET secrets_sealed = 'plain'`), /secrets_sealed_format/);
    await assert.rejects(db.exec(`INSERT INTO tracking_check_runs (share_token_hash) VALUES ('${sha('x')}')`), /share_expiry/);
    await assert.rejects(db.exec(`UPDATE tracking_check_runs SET share_token_hash = 'not-hex' WHERE share_token IS NOT NULL`));

    // New writes after the deploy: hash only, no plaintext.
    await db.exec(`INSERT INTO tracking_check_runs (share_token_hash, share_expires_at) VALUES ('${sha('new')}', now() + interval '1 day');
      INSERT INTO canary_hits (token_hash) VALUES ('${sha('new-canary')}');
      INSERT INTO site_integrations (site_id, integration_type, is_active) VALUES (gen_random_uuid(), 'bing_webmaster', true);`);

    const drop = read('supabase/migrations-after-sealing/20261231900002_drop_plaintext_secrets_2.sql');
    await assert.rejects(db.exec(drop), /site_integrations: 1 rows still hold a plaintext key/);
    await db.exec(`UPDATE site_integrations SET encrypted_credentials = NULL`);
    await assert.rejects(db.exec(drop), /company_integrations: 1 rows still hold plaintext secrets/);
    await db.exec(`UPDATE company_integrations SET secrets_sealed = 'v1:AAAA', credentials = NULL, oauth_refresh_token = NULL`);
    // A share link created by an old function version between push and deploy is hashed by the drop.
    await db.exec(`INSERT INTO tracking_check_runs (share_token, share_expires_at) VALUES ('late-tok', now() + interval '1 day')`);
    await db.exec(drop);

    const late = await db.query(`SELECT count(*)::int AS n FROM tracking_check_runs WHERE share_token_hash = '${sha('late-tok')}'`);
    assert.equal(late.rows[0].n, 1);
    const left = await db.query(`SELECT table_name, column_name FROM information_schema.columns
      WHERE (table_name, column_name) IN (('site_integrations','encrypted_credentials'), ('company_integrations','credentials'),
        ('company_integrations','oauth_access_token'), ('company_integrations','oauth_refresh_token'),
        ('tracking_check_runs','share_token'), ('canary_hits','token'))`);
    assert.deepEqual(left.rows, []);
    await assert.rejects(db.exec(`INSERT INTO tracking_check_runs (share_token_hash) VALUES ('${sha('y')}')`), /share_expiry/);
  } finally {
    await db.close();
  }
});
