// The weekly email: opt-in, once per week, missing data is "not measured", nothing sent without Resend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSqlFixture } from './run-sql.mjs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { addDays, reportLine, unsubscribeToken, weeklyReportEmail } from '../../supabase/functions/_shared/weekly-report.ts';

const S1 = '11111111-1111-4111-8111-111111111111';
const WEEK = '2027-01-04';
const KEY = btoa('k'.repeat(32));

test('PostgreSQL: due in the site time zone, owner only, claimed once', () => runSqlFixture(new URL('./weekly-report.sql', import.meta.url)));

const days = (from, values) => values.map((value, i) => ({ day: addDays(from, i), value, coverage: value === null ? 'not_measured' : 'measured' }));

test('a week without a measured day is not measured, and only two full weeks are compared', () => {
  const s = { label: 'Visits', how: 'Install it.' };
  const before = days('2026-12-28', [10, 10, 10, 10, 10, 10, 10]);
  assert.deepEqual(reportLine(s, [...before, ...days(WEEK, [15, 15, 15, 15, 15, 15, 15])], WEEK), { ...s, total: 105, days: 7, changePct: 50 });
  assert.deepEqual(reportLine(s, [...before, ...days(WEEK, [15, null, 0, 0, 0, 0, 0])], WEEK), { ...s, total: 15, days: 6, changePct: null });
  const none = reportLine(s, days(WEEK, [null, null, null, null, null, null, null]), WEEK);
  assert.deepEqual([none.total, none.changePct], [null, null]);
  const { html, subject } = weeklyReportEmail({ domain: 'https://a.test/', weekStart: WEEK, lines: [none], openAlerts: 0, lostPageViews: 3 });
  assert.match(html, /Not measured/);
  assert.match(html, /3 page views could not be stored/);
  assert.equal(subject, 'a.test: week 2027-01-04 to 2027-01-10');
});

function setup({ env = { RESEND_API_KEY: 're_test' }, claimed = true, seriesError = null, resend = 200 } = {}) {
  const rpcs = [];
  const db = mockDatabase((op) => (op.table === 'ingest_failures_daily' ? { data: [{ failures: 2 }], error: null } : { data: null, count: 1, error: null }), async (name, args) => {
    rpcs.push(name);
    if (name === 'weekly_report_cron_secret_matches') return { data: args.p_secret === 'x'.repeat(64), error: null };
    if (name === 'weekly_reports_due') return { data: [{ site_id: S1, domain: 'https://a.test', user_id: 'u1', week_start: WEEK }], error: null };
    if (name === 'claim_weekly_report') return { data: claimed, error: null };
    if (name === 'get_measurement_series') return seriesError ? { data: null, error: seriesError } : { data: days(WEEK, [1, 1, 1, 1, 1, 1, 1]), error: null };
    return { data: null, error: null };
  });
  db.client.auth = { admin: { getUserById: async () => ({ data: { user: { email: 'owner@example.test' } } }) } };
  const sent = [];
  const fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: resend }); };
  const handler = loadEdge('weekly-report', db.client, { env: { SECRETS_SEAL_KEY: KEY, SUPABASE_URL: 'https://p.test', ...env }, fetch });
  const call = (query = '', headers = { 'x-cron-secret': 'x'.repeat(64) }) => handler(new Request(`https://fn.test/weekly-report${query}`, { method: 'POST', headers }));
  const updates = () => db.calls.filter((c) => c.table === 'weekly_report_settings' && c.type === 'update').map((c) => c.payload);
  return { call, sent, rpcs, updates };
}

test('sends one report to the owner with a one-click unsubscribe', async () => {
  const { call, sent, updates } = setup();
  assert.deepEqual(await (await call()).json(), { configured: true, due: 1, sent: 1, failed: 0 });
  assert.deepEqual(sent[0].to, ['owner@example.test']);
  assert.match(sent[0].headers['List-Unsubscribe'], new RegExp(`unsubscribe=${S1}&token=[0-9a-f]{64}>$`));
  assert.ok(updates()[0].last_sent_at);
});

test('nothing is sent without Resend, a valid cron secret or the claim', async () => {
  const noKey = setup({ env: { RESEND_API_KEY: '' } });
  assert.deepEqual(await (await noKey.call()).json(), { configured: false, sent: 0 });
  assert.ok(!noKey.rpcs.includes('claim_weekly_report'), 'the week is not used up');
  assert.equal((await setup().call('', {})).status, 401);
  const taken = setup({ claimed: false });
  await taken.call();
  for (const s of [noKey, taken]) assert.equal(s.sent.length, 0);
});

test('a failed read sends nothing, and a failed delivery is tried again', async () => {
  const read = setup({ seriesError: { message: 'timeout' } });
  assert.equal((await (await read.call()).json()).failed, 1);
  assert.deepEqual([read.sent.length, read.updates().length], [0, 0]);
  const delivery = setup({ resend: 500 });
  await delivery.call();
  assert.deepEqual(delivery.updates(), [{ last_week: '2026-12-28' }]);
});

test('unsubscribe needs the right token', async () => {
  const { call, updates } = setup();
  assert.equal((await call(`?unsubscribe=${S1}&token=${'0'.repeat(64)}`, {})).status, 403);
  assert.equal(updates().length, 0);
  assert.equal((await call(`?unsubscribe=${S1}&token=${await unsubscribeToken(S1, KEY)}`, {})).status, 200);
  assert.deepEqual(updates(), [{ enabled: false }]);
});
