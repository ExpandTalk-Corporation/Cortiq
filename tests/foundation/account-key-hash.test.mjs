// tests/foundation/account-key-hash.test.mjs
// Account keys are looked up by SHA-256 hash (companies.api_key_hash). The SQL backfill and
// trigger must produce exactly the hash the Edge Functions compute, or every installed
// WordPress plugin that still sends the account key would stop tracking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { accountKeyHash, findCompanyByAccountKey } from '../../supabase/functions/_shared/account-key.ts';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

test('accountKeyHash is lower-case hex SHA-256 of the UTF-8 key', async () => {
  assert.equal(await accountKeyHash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('findCompanyByAccountKey filters on api_key_hash, never on api_key', async () => {
  const calls = [];
  const client = {
    from(table) {
      const q = {
        select(cols) { calls.push(['select', table, cols]); return q; },
        eq(col, val) { calls.push(['eq', col, val]); return q; },
        maybeSingle: async () => ({ data: { id: 'c-1' }, error: null }),
      };
      return q;
    },
  };
  const company = await findCompanyByAccountKey(client, 'abc', 'id');
  assert.deepEqual(company, { id: 'c-1' });
  assert.deepEqual(calls[1], ['eq', 'api_key_hash', await accountKeyHash('abc')]);
  assert.equal(await findCompanyByAccountKey(client, '', 'id'), null);
});

test('PostgreSQL: backfill + trigger match the JS hash; issue_company_api_key stores only a hash', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
        api_key text UNIQUE NOT NULL DEFAULT md5(random()::text), is_active boolean DEFAULT true);
      INSERT INTO public.companies (id, name, api_key) VALUES ('11111111-1111-4111-8111-111111111111', 'A', 'legacy+key/åäö==');
    `);
    await db.exec(read('supabase/migrations/20261231200003_company_api_key_hash.sql'));

    const backfilled = await db.query(`SELECT api_key_hash FROM companies WHERE name = 'A'`);
    assert.equal(backfilled.rows[0].api_key_hash, await accountKeyHash('legacy+key/åäö=='));

    await db.exec(`INSERT INTO companies (name, api_key) VALUES ('B', 'new-key')`);
    const inserted = await db.query(`SELECT api_key_hash FROM companies WHERE name = 'B'`);
    assert.equal(inserted.rows[0].api_key_hash, await accountKeyHash('new-key'));

    const issued = await db.query(`SELECT public.issue_company_api_key('11111111-1111-4111-8111-111111111111') AS k`);
    const key = issued.rows[0].k;
    assert.match(key, /^cak_[0-9a-f]{64}$/);
    const after = await db.query(`SELECT api_key, api_key_hash FROM companies WHERE name = 'A'`);
    assert.equal(after.rows[0].api_key, null, 'plaintext cleared');
    assert.equal(after.rows[0].api_key_hash, await accountKeyHash(key));

    const grants = await db.query(`SELECT has_function_privilege('authenticated', 'public.issue_company_api_key(uuid)', 'EXECUTE') AS a,
                                          has_function_privilege('service_role', 'public.issue_company_api_key(uuid)', 'EXECUTE') AS s`);
    assert.deepEqual(grants.rows[0], { a: false, s: true });

    // After the drop migration (account-key part) api_key is gone and the function still works.
    const drop = read('supabase/migrations/20261231200010_drop_plaintext_secrets.sql');
    const accountPart = drop.slice(drop.indexOf('-- Account keys: only the hash remains.'), drop.indexOf('-- Search Console:'));
    await db.exec(accountPart);
    const cols = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'companies' AND column_name = 'api_key'`);
    assert.equal(cols.rows.length, 0, 'api_key dropped');
    const reissued = await db.query(`SELECT public.issue_company_api_key('11111111-1111-4111-8111-111111111111') AS k`);
    const hashAfterDrop = await db.query(`SELECT api_key_hash FROM companies WHERE name = 'A'`);
    assert.equal(hashAfterDrop.rows[0].api_key_hash, await accountKeyHash(reissued.rows[0].k));
    const grantsAfterDrop = await db.query(`SELECT has_function_privilege('authenticated', 'public.issue_company_api_key(uuid)', 'EXECUTE') AS a`);
    assert.equal(grantsAfterDrop.rows[0].a, false);
  } finally {
    await db.close();
  }
});

test('no Edge Function looks an account key up by the plaintext companies.api_key', () => {
  const dir = new URL('supabase/functions/', root);
  const offenders = [];
  for (const fn of readdirSync(dir, { withFileTypes: true })) {
    if (!fn.isDirectory() || fn.name === 'analytics-content') continue; // being deleted by another task
    for (const file of readdirSync(new URL(`${fn.name}/`, dir))) {
      if (!/\.(ts|js|mjs)$/.test(file)) continue;
      const src = read(`supabase/functions/${fn.name}/${file}`);
      if (/\.eq\(\s*['"]api_key['"]/.test(src) || /select\([^)]*['"`][^'"`]*\bapi_key\b(?!_)/.test(src) && /from\(\s*['"]companies['"]/.test(src)) {
        offenders.push(`${fn.name}/${file}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
  assert.doesNotMatch(read('src/components/dashboard/tabs/AgentOpsTab.tsx'), /select\(\s*['"]api_key['"]/);
});
