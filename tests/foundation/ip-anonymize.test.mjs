// tests/foundation/ip-anonymize.test.mjs
// The Edge Function helper (_shared/ip.ts) and the database trigger (public.anonymize_ip) must truncate
// every IP the same way: IPv4 /24, IPv6 /48, IPv4-mapped as IPv4, and NULL — never the input — otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { anonymizeIP } from '../../supabase/functions/_shared/ip.ts';

const MIGRATION = '20261215000001_harden_anonymize_ip.sql';

const CASES = [
  ['203.0.113.7', '203.0.113.0'],
  ['203.0.113.0', '203.0.113.0'],
  [' 203.0.113.7 ', '203.0.113.0'],
  ['203.0.113.7:443', '203.0.113.0'],
  ['203.0.113.7/32', '203.0.113.0'],
  ['203.0.113.0/24', '203.0.113.0'],
  ['203.0.113.7, 10.0.0.1', '203.0.113.0'],
  ['2001:db8:1:2:3:4:5:6', '2001:db8:1::'],
  ['2001:DB8:1:2:3:4:5:6', '2001:db8:1::'],
  ['2001:db8:1:2::1', '2001:db8:1::'],
  ['2001:db8::1', '2001:db8::'],
  ['2001:db8:1::', '2001:db8:1::'],
  ['2001:db8:1:2::', '2001:db8:1::'],
  ['2001:0:5::9', '2001:0:5::'],
  ['0:0:5::9', '0:0:5::'],
  ['::1', '::'],
  ['::', '::'],
  ['[2001:db8:1:2::1]:443', '2001:db8:1::'],
  ['2001:db8:1:2::1/64', '2001:db8:1::'],
  ['::ffff:203.0.113.7', '203.0.113.0'],
  ['::FFFF:cb00:7107', '203.0.113.0'],
  ['64:ff9b::203.0.113.7', '64:ff9b::'],
  ['', null],
  ['unknown', null],
  ['203.0.113', null],
  ['203.0.113.256', null],
  ['1.2.3.4.5', null],
  ['2001:db8::1::2', null],
  ['2001:db8:1:2:3:4:5:6:7', null],
  ['2001:db8:1:2:3:4:5', null],
  ['gggg::1', null],
  ['fe80::1%eth0', null],
  ['<script>', null],
];

test('anonymizeIP (Edge Functions) truncates or returns null', () => {
  for (const [input, expected] of CASES) assert.equal(anonymizeIP(input), expected, `anonymizeIP(${JSON.stringify(input)})`);
  assert.equal(anonymizeIP(null), null);
  assert.equal(anonymizeIP(undefined), null);
});

test('PostgreSQL: anonymize_ip matches the Edge Function helper; triggers truncate inserts and updates', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.ai_bot_traffic (id serial PRIMARY KEY, ip_address text);
      CREATE TABLE public.security_audit_log (id serial PRIMARY KEY, ip_address text);
      CREATE TABLE public.cloudflare_traffic (id serial PRIMARY KEY, ip_subnet text);
      CREATE FUNCTION public.auto_anonymize_ip() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER trigger_anonymize_ip_ai_bot_traffic BEFORE INSERT ON public.ai_bot_traffic
        FOR EACH ROW EXECUTE FUNCTION public.auto_anonymize_ip();
      INSERT INTO public.ai_bot_traffic (ip_address) VALUES ('2001:db8:1:2::'), ('198.51.100.9:80'), ('unknown'), (NULL);
      INSERT INTO public.cloudflare_traffic (ip_subnet) VALUES ('198.51.100.0/24');
    `);
    await db.exec(readFileSync(new URL(`../../supabase/migrations/${MIGRATION}`, import.meta.url), 'utf8'));

    for (const [input, expected] of CASES) {
      const { rows } = await db.query('SELECT public.anonymize_ip($1) AS v', [input]);
      assert.equal(rows[0].v, expected, `anonymize_ip(${JSON.stringify(input)})`);
    }

    const backfilled = await db.query('SELECT ip_address FROM public.ai_bot_traffic ORDER BY id');
    assert.deepEqual(backfilled.rows.map((r) => r.ip_address), ['2001:db8:1::', '198.51.100.0', null, null]);
    const subnet = await db.query('SELECT ip_subnet FROM public.cloudflare_traffic');
    assert.equal(subnet.rows[0].ip_subnet, '198.51.100.0');

    await db.exec(`INSERT INTO public.security_audit_log (ip_address) VALUES ('192.0.2.44'), ('not an ip')`);
    const audit = await db.query('SELECT ip_address FROM public.security_audit_log ORDER BY id');
    assert.deepEqual(audit.rows.map((r) => r.ip_address), ['192.0.2.0', null]);

    await db.exec(`UPDATE public.ai_bot_traffic SET ip_address = '2001:db8:9:9:9::1' WHERE id = 1`);
    const updated = await db.query('SELECT ip_address FROM public.ai_bot_traffic WHERE id = 1');
    assert.equal(updated.rows[0].ip_address, '2001:db8:9::');

    const triggers = await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.ai_bot_traffic'::regclass AND NOT tgisinternal`);
    assert.deepEqual(triggers.rows.map((r) => r.tgname), ['anonymize_ip_address']);
  } finally {
    await db.close();
  }
});
