// tests/foundation/jurisdiction-admin.test.mjs
// Compliance Center: admin-only RPC, collector lists in sync with the runbook and the fn CHECK, read-only UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { jurisdictionDb, asUser, read, OWNER, ADMIN, S1, S2 } from './jurisdiction-db-fixture.mjs';
import { NOT_YET_WIRED, WIRED_COLLECTORS, marketsForCountry, parseAdminOverview, rulesMatrix } from '../../src/lib/jurisdictionAdmin.ts';
import { MARKETS, PACK, PURPOSES } from '../../src/lib/jurisdiction.ts';

const MIGRATION = '../../supabase/migrations/20261219000001_jurisdiction_admin_view.sql';

test('collectors: wired list equals the latest fn CHECK; unwired list equals the runbook section', () => {
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  const latest = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().reverse()
    .map((f) => readFileSync(new URL(f, dir), 'utf8'))
    .find((s) => /jurisdiction_decisions_daily_fn_check|fn\s+text NOT NULL CHECK \(fn IN/.test(s));
  const check = latest.match(/fn IN \(([^)]*)\)/)[1];
  const fns = [...check.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...fns].sort(), [...WIRED_COLLECTORS].sort());

  const rb = read('../../docs/runbooks/jurisdiction-enforcement.md');
  const section = rb.slice(rb.indexOf('## Not yet wired'), rb.indexOf('\n## ', rb.indexOf('## Not yet wired') + 3));
  const named = [...new Set([...section.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)].map((m) => m[1]))].sort();
  assert.deepEqual(named, NOT_YET_WIRED.map((c) => c.fn).sort());
  for (const c of NOT_YET_WIRED) assert.ok(!WIRED_COLLECTORS.includes(c.fn), c.fn);
});

test('rulesMatrix: every market x purpose from the engine; nothing below approved_internal counts as production', () => {
  const m = rulesMatrix();
  assert.equal(m.length, MARKETS.length * PURPOSES.length);
  for (const c of m) {
    for (const r of c.rules) assert.equal(r.production, r.status === 'approved_internal' || r.status === 'reviewed_counsel');
    if (!c.rules.some((r) => r.production)) { assert.equal(c.baseline, true); assert.equal(c.effective, 'needs_opt_in'); }
  }
  const eu = m.find((c) => c.market === 'eu' && c.purpose === 'statistics');
  assert.deepEqual(eu.rules.map((r) => r.id), PACK.rules.filter((r) => r.markets.includes('eu') && r.purposes.includes('statistics')).map((r) => r.id));
  assert.match(eu.rules[0].sourcesChecked, /^\d{4}-\d{2}-\d{2}$/);
});

test('marketsForCountry: US and CA are not split; unknown stays unknown', () => {
  assert.deepEqual(marketsForCountry('SE'), ['eu']);
  assert.deepEqual(marketsForCountry('US'), ['us_ca', 'us_other']);
  assert.deepEqual(marketsForCountry('CA'), ['ca_qc', 'ca_other']);
  assert.equal(marketsForCountry(''), null);
  assert.deepEqual(marketsForCountry('JP'), ['other']);
});

test('parseAdminOverview sums totals and tolerates null', () => {
  const o = parseAdminOverview({ from: '2026-11-03', days: 30, shadow: [
    { fn: 'aggregate-hit', purpose: 'statistics', country: 'SE', decisions: 10, would_stop: '4', enforced_drops: 1, sites: 2 },
    { fn: 'server-hit', purpose: 'agent_measurement', country: '', decisions: 5, would_stop: 0, enforced_drops: 0, sites: 1 }],
    test_sites: [{ site_id: S1, domain: 'one.se', flagged_at: '2026-11-20T00:00:00Z', note: null }] });
  assert.deepEqual(o.totals, { decisions: 15, wouldStop: 4, enforcedDrops: 1 });
  assert.equal(o.testSites[0].domain, 'one.se');
  assert.deepEqual(parseAdminOverview(null).shadow, []);
});

const DECISIONS = `
  CREATE TABLE public.jurisdiction_decisions_daily (site_id uuid, day date, fn text, purpose text, country text,
    rule_id text, outcome text, reason text, evidence text, enforced boolean, count integer);`;

test('admin RPC: admin only, search_path empty, revoked from anon; shadow totals and test sites', async () => {
  const sql = read(MIGRATION);
  assert.match(sql, /get_jurisdiction_admin_overview[\s\S]*SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.get_jurisdiction_admin_overview\(integer\) FROM PUBLIC, anon;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.is_platform_admin\(\) FROM PUBLIC, anon;/);
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/i, 'read-only');

  const pg = await jurisdictionDb(DECISIONS);
  try {
    await pg.exec(sql);
    await pg.exec('GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;');
    const today = "(now() AT TIME ZONE 'UTC')::date";
    await pg.exec(`INSERT INTO public.jurisdiction_decisions_daily VALUES
      ('${S1}', ${today}, 'aggregate-hit', 'statistics', 'SE', 'baseline', 'needs_opt_in', 'consent_missing', 'none', false, 4),
      ('${S2}', ${today}, 'aggregate-hit', 'statistics', 'SE', 'baseline', 'needs_opt_in', 'allowed', 'ledger', false, 6),
      ('${S1}', ${today}, 'aggregate-hit', 'statistics', 'SE', 'tighten.statistics', 'blocked', 'customer_off', 'none', true, 2),
      ('${S1}', ${today} - 40, 'aggregate-hit', 'statistics', 'SE', 'baseline', 'needs_opt_in', 'consent_missing', 'none', false, 99);
      INSERT INTO public.jurisdiction_test_sites (site_id, flagged_by, note) VALUES ('${S2}', '${ADMIN}', 'staging');`);

    const r = await asUser(pg, ADMIN, () => pg.query('SELECT public.get_jurisdiction_admin_overview(30) AS o'));
    const o = r.rows[0].o;
    assert.deepEqual(o.shadow, [{ fn: 'aggregate-hit', purpose: 'statistics', country: 'SE', decisions: 12, would_stop: 4, enforced_drops: 2, sites: 2 }]);
    assert.deepEqual(o.test_sites.map((t) => [t.domain, t.note]), [['two.se', 'staging']]);
    assert.equal((await asUser(pg, ADMIN, () => pg.query('SELECT public.is_platform_admin() AS a'))).rows[0].a, true);

    await assert.rejects(asUser(pg, OWNER, () => pg.query('SELECT public.get_jurisdiction_admin_overview(30)')), /not authorised/);
    assert.equal((await asUser(pg, OWNER, () => pg.query('SELECT public.is_platform_admin() AS a'))).rows[0].a, false);
    await assert.rejects(asUser(pg, ADMIN, () => pg.query('SELECT public.get_jurisdiction_admin_overview(0)')), /invalid range/);
    await pg.exec(`SET ROLE anon;`);
    await assert.rejects(pg.query('SELECT public.get_jurisdiction_admin_overview(30)'), /permission denied/);
    await pg.exec('RESET ROLE;');
  } finally { await pg.close(); }
});

test('Compliance Center: admins only, read-only, disclaimer, mounted in the rules tab', () => {
  const ui = readFileSync(new URL('../../src/components/dashboard/jurisdiction/ComplianceCenter.tsx', import.meta.url), 'utf8');
  assert.match(ui, /DISCLAIMER/);
  assert.match(ui, /if \(!isAdmin\) return null;/);
  assert.doesNotMatch(ui, /<Button|onClick|\.insert\(|\.update\(|\.upsert\(|\.delete\(/, 'no approve button, no emergency stop, no writes');
  for (const bad of [/no consent needed/i, /GDPR-compliant without consent/i, /no banner needed/i]) assert.doesNotMatch(ui, bad);
  const cmp = readFileSync(new URL('../../src/components/dashboard/CMPDashboard.tsx', import.meta.url), 'utf8');
  assert.match(cmp, /<RulesByMarketTab selectedSite=\{selectedSite\} \/>\s*<ComplianceCenter \/>/);
});
