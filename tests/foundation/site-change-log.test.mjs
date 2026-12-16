// site_change_log, the site_changes view, measurement_quality_periods and their retention
// (spec 2026-12-16-measurement-intelligence-design.md §5, §10, §15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, S1, S2 } from './measurement-intel-fixture.mjs';
import { CHANGE_SERIES } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const db = () => intelDb({ upTo: 2 });
const log = async (pg, site = S1) => (await pg.query(
  `SELECT setting, source_table, actor, actor_kind, old_value, new_value FROM public.site_change_log
    WHERE site_id = $1 ORDER BY id`, [site])).rows;

test('sites settings are logged with the actor; other columns are not', async () => {
  const pg = await db();
  await asUser(pg, OWNER, () => pg.query(
    `UPDATE public.sites SET tracking_mode = 'cookieless', banner_language = 'sv', domain = 'new.example.test' WHERE id = $1`, [S1]));
  let rows = await log(pg);
  assert.deepEqual(rows.map((r) => r.setting).sort(), ['banner_language', 'tracking_mode']);
  const tm = rows.find((r) => r.setting === 'tracking_mode');
  assert.deepEqual([tm.old_value, tm.new_value, tm.actor, tm.actor_kind, tm.source_table],
    ['full', 'cookieless', OWNER, 'user', 'sites']);

  await pg.query(`UPDATE public.sites SET is_active = false WHERE id = $1`, [S1]);   // no JWT = service
  rows = await log(pg);
  const act = rows.find((r) => r.setting === 'is_active');
  assert.deepEqual([act.old_value, act.new_value, act.actor, act.actor_kind], [true, false, null, 'service']);

  await pg.query(`UPDATE public.sites SET timezone = timezone WHERE id = $1`, [S1]);  // same value
  assert.equal((await log(pg)).length, 3);
});

test('goal changes are a diff without selector values; a reorder logs nothing', async () => {
  const pg = await db();
  const g1 = { id: 'g1', name: 'Lead', type: 'form_submission', selector: '#secret-form', is_primary: false };
  const g2 = { id: 'g2', name: 'Call', type: 'phone_click', selector: 'a[href^="tel:"]' };
  const set = (goals) => pg.query(`UPDATE public.sites SET conversion_goals = $2::jsonb WHERE id = $1`, [S1, JSON.stringify(goals)]);

  await set([g1]);
  await set([{ ...g1, name: 'Lead form', is_primary: true }, g2]);
  await set([g2, { ...g1, name: 'Lead form', is_primary: true }]);       // reorder only
  await set([g2, { ...g1, name: 'Lead form', is_primary: true, selector: '#other-secret' }]);
  await set([g2]);

  const rows = (await log(pg)).filter((r) => r.setting === 'conversion_goals');
  assert.equal(rows.length, 4, 'the reorder is not logged');
  assert.ok(rows.every((r) => r.old_value === null));
  assert.deepEqual(rows[0].new_value, { added: [{ id: 'g1', name: 'Lead', type: 'form_submission' }], removed: [], changed: [] });
  assert.deepEqual(rows[1].new_value, {
    added: [{ id: 'g2', name: 'Call', type: 'phone_click' }], removed: [],
    changed: [{ id: 'g1', name: 'Lead form', fields: ['is_primary', 'name'], is_primary: { old: false, new: true } }],
  });
  assert.deepEqual(rows[2].new_value.changed, [{ id: 'g1', name: 'Lead form', fields: ['selector'] }]);
  assert.deepEqual(rows[3].new_value.removed, [{ id: 'g1', name: 'Lead form', type: 'form_submission' }]);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes('secret') && !text.includes('tel:'), 'selector values never logged');
});

test('gdpr_settings: insert and update are logged, the contact email never', async () => {
  const pg = await db();
  await asUser(pg, OWNER, () => pg.query(
    `INSERT INTO public.gdpr_settings (site_id, data_retention_days, contact_email) VALUES ($1, 30, 'dpo@example.test')`, [S1]));
  let rows = await log(pg);
  assert.deepEqual(rows.map((r) => r.setting).sort(), ['anonymize_ip', 'click_to_load_enabled', 'cookie_consent_enabled',
    'cookiefree_method', 'cookiefree_mode', 'data_retention_days', 'heatmap_tracking_enabled', 'support_gpc']);
  assert.ok(rows.every((r) => r.old_value === null && r.source_table === 'gdpr_settings'));

  await asUser(pg, OWNER, () => pg.query(`UPDATE public.gdpr_settings SET contact_email = 'new@example.test' WHERE site_id = $1`, [S1]));
  assert.equal((await log(pg)).length, 8);
  await asUser(pg, OWNER, () => pg.query(`UPDATE public.gdpr_settings SET support_gpc = false WHERE site_id = $1`, [S1]));
  rows = await log(pg);
  assert.deepEqual(rows.at(-1).setting, 'support_gpc');
  assert.deepEqual([rows.at(-1).old_value, rows.at(-1).new_value], [true, false]);
  assert.ok(!JSON.stringify(rows).includes('example.test'));
});

test('jurisdiction tighten: insert, update and delete are logged; a no-op update is not', async () => {
  const pg = await db();
  await asUser(pg, OWNER, async () => {
    await pg.query(`INSERT INTO public.site_jurisdiction_tighten (site_id, purpose, setting) VALUES ($1, 'analytics', 'opt_in')`, [S1]);
    await pg.query(`UPDATE public.site_jurisdiction_tighten SET setting = 'off' WHERE site_id = $1`, [S1]);
    await pg.query(`UPDATE public.site_jurisdiction_tighten SET set_at = now() WHERE site_id = $1`, [S1]);
    await pg.query(`DELETE FROM public.site_jurisdiction_tighten WHERE site_id = $1`, [S1]);
  });
  const rows = await log(pg);
  assert.deepEqual(rows.map((r) => [r.setting, r.old_value, r.new_value]), [
    ['jurisdiction_tighten', null, { purpose: 'analytics', setting: 'opt_in' }],
    ['jurisdiction_tighten', { purpose: 'analytics', setting: 'opt_in' }, { purpose: 'analytics', setting: 'off' }],
    ['jurisdiction_tighten', { purpose: 'analytics', setting: 'off' }, null],
  ]);
  assert.ok(rows.every((r) => r.actor === OWNER && r.source_table === 'site_jurisdiction_tighten'));
});

test('deleting a site with tighten rows succeeds and leaves no log rows', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.site_jurisdiction_tighten (site_id, purpose, setting) VALUES ($1, 'analytics', 'off')`, [S2]);
  await pg.query(`UPDATE public.sites SET tracking_mode = 'cookieless' WHERE id = $1`, [S2]);
  await pg.query(`DELETE FROM public.sites WHERE id = $1`, [S2]);
  assert.equal((await log(pg, S2)).length, 0);
});

test('snippet_version: a real change is logged, the same value or null is not', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.site_uptime (site_id, checked_at, snippet_version) VALUES ($1, now(), '5.5.20')`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = '5.5.20', checked_at = now() WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = NULL WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = '5.5.26' WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET checked_at = now() WHERE site_id = $1`, [S1]);
  const rows = await log(pg);
  assert.deepEqual(rows.map((r) => [r.setting, r.old_value, r.new_value]), [
    ['snippet_version', null, '5.5.20'],
    ['snippet_version', null, '5.5.26'],
  ]);
});

test('site_changes unions the logs for the owner only and never shows identifying fields', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO public.ga_property_changes (site_id, old_property_id, new_property_id) VALUES ('${S1}', 'properties/987654', 'properties/876543');
    INSERT INTO public.site_legal_profile_log (site_id, establishment_country, markets, answers) VALUES ('${S1}', 'SE', '{SE,NO}', '{"secretanswer": true}');
    INSERT INTO public.policy_confirmations (site_id, consent_setup, tracking_mode, policy_url, checklist_version)
      VALUES ('${S1}', 'cortiq-banner', 'full', 'https://one.example.test/privacypage', 'v3');
    INSERT INTO public.server_log_imports (site_id, filename, log_format, status, processed_lines) VALUES ('${S1}', 'access-secretfile.log', 'combined', 'completed', 10);
    INSERT INTO public.external_import_runs (site_id, source, date_from, date_to, status, rows) VALUES ('${S1}', 'ga4', '2026-12-01', '2026-12-07', 'ok', 4);
    UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = now(), reported_channel_enabled_at = now() WHERE id = '${S1}';
    INSERT INTO public.ga_property_changes (site_id, new_property_id) VALUES ('${S2}', 'properties/111');
  `);
  const rows = await asUser(pg, OWNER, async () =>
    (await pg.query(`SELECT site_id, kind, setting, summary, source FROM public.site_changes`)).rows
      .sort((a, b) => (a.setting < b.setting ? -1 : 1)));   // code-unit order, independent of DB collation
  assert.ok(rows.every((r) => r.site_id === S1), 'only the owner\'s site');
  assert.deepEqual(rows.map((r) => r.setting), ['aggregate_measurement', 'ga4', 'ga_property_id', 'legal_profile',
    'policy_confirmation', 'reported_channel', 'server_logs']);
  assert.equal(rows.find((r) => r.setting === 'aggregate_measurement').source, 'site_change_log', 'enabled_at row deduplicated');
  assert.deepEqual(rows.find((r) => r.setting === 'legal_profile').summary, { establishment_country: 'SE', markets: ['SE', 'NO'] });
  assert.equal(rows.find((r) => r.setting === 'ga4').kind, 'import_run');
  const text = JSON.stringify(rows);
  for (const s of ['987654', '876543', 'secretanswer', 'privacypage', 'secretfile']) assert.ok(!text.includes(s), s);

  assert.equal(await asUser(pg, OTHER, async () =>
    (await pg.query(`SELECT count(*)::int AS n FROM public.site_changes WHERE site_id = $1`, [S1])).rows[0].n), 0);
  await asUser(pg, OWNER, () => assert.rejects(
    pg.query(`SELECT old_property_id FROM public.ga_property_changes`), /permission denied/));
});

test('clients cannot write the log or quality periods', async () => {
  const pg = await db();
  await asUser(pg, OWNER, async () => {
    await assert.rejects(pg.query(`INSERT INTO public.site_change_log (site_id, actor_kind, source_table, setting)
      VALUES ($1, 'user', 'sites', 'timezone')`, [S1]), /permission denied|row-level security/);
    await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
      VALUES ($1, 'sessions', '2026-12-01', '2026-12-02', 'missing', 'coverage')`, [S1]), /permission denied|row-level security/);
  });
});

test('quality periods: owner reads own rows; owner reports never confirm a fault', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, subject, day_from, day_to, status, basis)
    VALUES ($1, 'form_completions', '{"form_id":"contact"}', '2026-12-01', '2026-12-03', 'suspected_fault', 'diagnosis'),
           ($2, 'all', NULL, '2026-12-01', '2026-12-01', 'missing', 'coverage')`, [S1, S2]);
  await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
    VALUES ($1, 'sessions', '2026-12-01', '2026-12-01', 'confirmed_fault', 'owner_reported')`, [S1]), /check/i);
  await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
    VALUES ($1, 'campaigns', '2026-12-01', '2026-12-01', 'missing', 'coverage')`, [S1]), /check/i);
  const n = await asUser(pg, OWNER, async () =>
    (await pg.query(`SELECT count(*)::int AS n FROM public.measurement_quality_periods`)).rows[0].n);
  assert.equal(n, 1);
});

test('retention: the change log keeps at least 400 days, quality periods follow the site cutoff', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES ('${S1}', 30);
    DELETE FROM public.site_change_log;
    INSERT INTO public.site_change_log (site_id, changed_at, actor_kind, source_table, setting) VALUES
      ('${S1}', now() - interval '399 days', 'service', 'sites', 'timezone'),
      ('${S1}', now() - interval '401 days', 'service', 'sites', 'timezone'),
      ('${S2}', now() - interval '401 days', 'service', 'sites', 'timezone');
    INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis) VALUES
      ('${S1}', 'sessions', current_date - 40, current_date - 35, 'missing', 'coverage'),
      ('${S1}', 'sessions', current_date - 40, current_date - 5, 'missing', 'coverage'),
      ('${S2}', 'sessions', current_date - 40, current_date - 35, 'missing', 'coverage');
  `);
  const r = (await pg.query(`SELECT public.measurement_intel_retention() AS r`)).rows[0].r;
  assert.equal(r.site_change_log, 2, 'S1 401 d and S2 401 d (S2 default 365 → floor 400)');
  assert.equal(r.measurement_quality_periods, 1, 'only S1 period that ended before its 30-day cutoff');
  assert.ok('external_conversions_daily' in r && 'runs_timed_out' in r, 'PR 0 keys kept');
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.site_change_log`)).rows[0].n, 1);
});

test('every setting the change log can emit maps to series', () => {
  const MIG = new URL('../../supabase/migrations/', import.meta.url);
  const sql = readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith('_site_change_log.sql')), MIG), 'utf8');
  const triggerArgs = [...sql.matchAll(/EXECUTE FUNCTION public\.log_site_setting_changes\(([^)]*)\)/g)]
    .flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/'/g, '')));
  assert.ok(triggerArgs.includes('conversion_goals') && triggerArgs.includes('snippet_version'));
  const viewSettings = ['jurisdiction_tighten', 'ga_property_id', 'legal_profile', 'policy_confirmation', 'server_logs',
    'aggregate_measurement', 'reported_channel', 'ga4'];
  for (const s of viewSettings.slice(0, -1)) assert.ok(sql.includes(`'${s}'`), `migration emits ${s}`);
  for (const s of [...triggerArgs, ...viewSettings]) assert.ok(Object.hasOwn(CHANGE_SERIES, s), `CHANGE_SERIES has ${s}`);
});
