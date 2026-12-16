import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processBatch, buildSites, statesFor } from '../../supabase/functions/_shared/tracking-check/worker-core.ts';
import { fetchOk, st, req } from './tracking-check-fixtures.mjs';
import { createStore } from '../../supabase/functions/tracking-check-worker/store.ts';

function fakeStore(run, tasks) {
  const s = { run: { ...run }, tasks: tasks.map((t, i) => ({ id: `t${i}`, run_id: run.id, legacy: false, attempts: 0, status: 'pending', error: null, ...t })),
    observations: new Map(), results: null, failed: null, assessing: false };
  return Object.assign(s, {
    async recoverStale() {},
    async claimTasks(kind, limit) {
      const picked = s.tasks.filter((t) => t.status === 'pending' && t.kind === kind).slice(0, limit);
      for (const t of picked) { t.status = 'running'; t.attempts++; }
      return picked.map((t) => ({ ...t }));
    },
    async getRun() { return { ...s.run }; },
    async saveObservation(task, data) { s.observations.set(task.id, data); },
    async completeTask(id) { s.tasks.find((t) => t.id === id).status = 'done'; },
    async failTask(id, error, retry) { const t = s.tasks.find((x) => x.id === id); t.status = retry ? 'pending' : 'failed'; t.error = error; },
    async runsToFinalize() { return !s.assessing && s.tasks.every((t) => t.status === 'done' || t.status === 'failed') ? [s.run.id] : []; },
    async beginAssessing() { if (s.assessing) return false; s.assessing = true; return true; },
    async loadResults() { return s.tasks.map((t) => ({ task: { ...t }, data: s.observations.get(t.id) ?? null })); },
    async saveResults(id, findings, summary) { s.results = { findings, summary }; s.run.status = 'done'; },
    async failRun(id, error) { s.failed = error; s.run.status = 'failed'; },
    async hasPendingWork() { return s.tasks.some((t) => t.status === 'pending' || t.status === 'running'); },
  });
}
const browserObs = (url) => ({ url, cmp: 'cookieyes', states: [st('none'), st('reject'), st('accept', { requests: [req('https://js.hs-scripts.com/1.js')] })], forms: [] });
async function drain(store, probes) { for (let i = 0; i < 20; i++) { const r = await processBatch(store, probes); if (!r.more) return r; } throw new Error('did not finish'); }

test('drains a comparison run: fetch tasks first, then browser tasks, then assesses once', async () => {
  const run = { id: 'r1', mode: 'comparison', baseline_url: 'https://old.example', target_url: 'https://new.example', policy: null, auth_ciphertext: null };
  const store = fakeStore(run, [
    { site_role: 'baseline', path: '/pricing/', kind: 'fetch' }, { site_role: 'target', path: '/pricing/', kind: 'fetch' },
    { site_role: 'baseline', path: '/pricing/', kind: 'browser' }, { site_role: 'target', path: '/pricing/', kind: 'browser' },
  ]);
  const calls = [];
  const probes = {
    fetchProbe: async (url) => { calls.push(['fetch', url]); return fetchOk('/pricing/'); },
    browserProbe: async (url, states) => { calls.push(['browser', url, states.join(',')]); return browserObs(url); },
    openAuth: async () => { throw new Error('no auth expected'); },
  };
  const first = await processBatch(store, probes);
  assert.equal(first.processed, 2);
  assert.deepEqual(calls.map((c) => c[0]), ['fetch', 'fetch']);
  await drain(store, probes);
  assert.deepEqual(calls.slice(2), [['browser', 'https://old.example/pricing/', 'none,reject,accept'], ['browser', 'https://new.example/pricing/', 'none,reject,accept']]);
  assert.equal(store.run.status, 'done');
  assert.ok(store.results.findings.some((f) => f.checkKey === 'tags.present' && f.status === 'pass'));
  assert.match(store.results.summary.headline, /No blocking problems/);
});

test('retries a failing probe and marks the page untestable after three attempts', async () => {
  const run = { id: 'r2', mode: 'policy', baseline_url: null, target_url: 'https://new.example', policy: null, auth_ciphertext: 'sealed' };
  const store = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'fetch' }, { site_role: 'target', path: '/', kind: 'browser' }]);
  let opened = 0;
  const probes = {
    fetchProbe: async (_url, auth) => { assert.deepEqual(auth, { username: 'u', password: 'p' }); return fetchOk('/'); },
    browserProbe: async () => { throw new Error('Browserless 500'); },
    openAuth: async () => { opened++; return { username: 'u', password: 'p' }; },
  };
  await drain(store, probes);
  assert.equal(store.tasks[1].attempts, 3);
  assert.equal(store.tasks[1].status, 'failed');
  assert.ok(opened >= 1);
  const coverage = store.results.findings.find((f) => f.checkKey === 'coverage.untestable');
  assert.match(coverage.evidence.details[0], /Browserless 500/);
});

test('a finalisation error marks the run failed instead of leaving it running', async () => {
  const run = { id: 'r3', mode: 'policy', baseline_url: null, target_url: 'https://new.example', policy: null, auth_ciphertext: null };
  const store = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'browser' }]);
  const probes = { fetchProbe: async () => fetchOk('/'), browserProbe: async () => ({ url: 'x', cmp: null, states: null, forms: [] }), openAuth: async () => null };
  await drain(store, probes);
  assert.equal(store.run.status, 'failed');
  assert.ok(store.failed);
});

test('a finalisation error is sanitised before storage (no email or token leaks)', async () => {
  const run = { id: 'r3b', mode: 'policy', baseline_url: null, target_url: 'https://new.example', policy: null, auth_ciphertext: null };
  const store = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'fetch' }]);
  store.saveResults = async () => { throw new Error('store write failed for https://a.example/p?email=anna@x.example&token=abc123def456'); };
  const probes = { fetchProbe: async () => fetchOk('/'), browserProbe: async (url) => browserObs(url), openAuth: async () => null };
  await drain(store, probes);
  assert.equal(store.run.status, 'failed');
  assert.equal(store.failed, 'store write failed for https://a.example/p?email=~email&token=~');
});

test('buildSites groups tasks by role and path and keeps legacy pages separate', () => {
  const run = { id: 'r', mode: 'comparison', baseline_url: 'https://old.example', target_url: 'https://new.example', policy: null, auth_ciphertext: null };
  const t = (id, site_role, path, kind, extra = {}) => ({ id, run_id: 'r', site_role, path, kind, legacy: false, attempts: 1, status: 'done', error: null, ...extra });
  const { target, baseline } = buildSites(run, [
    { task: t('1', 'target', '/', 'fetch'), data: fetchOk('/') },
    { task: t('2', 'target', '/', 'browser', { status: 'failed', error: 'timeout' }), data: null },
    { task: t('3', 'target', '/', 'fetch', { legacy: true }), data: fetchOk('/') },
    { task: t('4', 'baseline', '/', 'fetch'), data: fetchOk('/') },
  ]);
  assert.equal(target.pages.length, 2);
  const home = target.pages.find((p) => !p.legacy);
  assert.equal(home.failed, 'timeout');
  assert.ok(home.fetch);
  assert.equal(baseline.origin, 'https://old.example');
  assert.deepEqual(statesFor('policy'), ['none', 'reject', 'accept', 'analytics_only', 'marketing_only']);
});

test('store: saveResults replaces earlier findings (idempotent retry) and beginAssessing stamps assessing_at', async () => {
  const ops = [];
  const db = {
    from(table) {
      const op = { table, type: 'select', filters: [] };
      const q = {
        select() { return q; }, eq(k, v) { op.filters.push([k, v]); return q; },
        insert(payload) { op.type = 'insert'; op.payload = payload; return q; },
        update(payload) { op.type = 'update'; op.payload = payload; return q; },
        delete() { op.type = 'delete'; return q; },
        then(yes, no) { ops.push(op); return Promise.resolve({ data: op.type === 'update' ? [{ id: 'r1' }] : null, error: null }).then(yes, no); },
      };
      return q;
    },
  };
  const store = createStore(db);
  const finding = { scope: 'Tags', checkKey: 'tags.present', title: 'T', status: 'pass', priority: null, explanation: '', fix: '', typicalOwner: null, evidence: { pages: [], details: [] } };
  await store.saveResults('r1', [finding], { headline: 'h' });
  assert.deepEqual(ops.map((o) => `${o.type} ${o.table}`), ['delete tracking_check_findings', 'insert tracking_check_findings', 'update tracking_check_runs']);
  assert.deepEqual(ops[0].filters, [['run_id', 'r1']]);
  ops.length = 0;
  assert.equal(await store.beginAssessing('r1'), true);
  assert.equal(ops[0].payload.status, 'assessing');
  assert.ok(Date.parse(ops[0].payload.assessing_at) > Date.now() - 5000);
});

const scheduleProbes = { fetchProbe: async () => fetchOk('/'), browserProbe: async (url) => browserObs(url), openAuth: async () => null };
const policyRun = (extra) => ({ mode: 'policy', baseline_url: null, target_url: 'https://new.example', policy: null, auth_ciphertext: null, ...extra });

test('a scheduled run is compared with the previous run of its schedule and raises a notice for new problems', async () => {
  const store = fakeStore(policyRun({ id: 'r5', schedule_id: 's1', trigger: 'scheduled' }), [{ site_role: 'target', path: '/', kind: 'fetch' }, { site_role: 'target', path: '/', kind: 'browser' }]);
  const asked = [];
  const alerts = [];
  store.previousRun = async (r) => {
    asked.push(r.schedule_id);
    return { id: 'r4', finishedAt: '2026-11-04T10:00:00Z', vendors: [], findings: [{ checkKey: 'old.problem', title: 'Old problem', status: 'fail', priority: 'high', scope: 'Tags' }] };
  };
  store.recordScheduleAlert = async (scheduleId, runId) => { alerts.push([scheduleId, runId]); };
  await drain(store, scheduleProbes);
  assert.equal(store.run.status, 'done');
  assert.deepEqual(asked, ['s1']);
  const diff = store.results.summary.diff;
  assert.equal(diff.previousRunId, 'r4');
  assert.deepEqual(diff.resolved.map((i) => i.checkKey), ['old.problem']);
  // The previous run had an empty vendor matrix; HubSpot now loads after "Accept all".
  assert.ok(store.results.summary.vendors.length > 0);
  assert.deepEqual(diff.newVendors.map((v) => v.id), store.results.summary.vendors.map((v) => v.id));
  assert.deepEqual(alerts, [['s1', 'r5']]);
});

test('runs without a schedule, the first run of a schedule and manual reruns raise no notice', async () => {
  const previous = { id: 'p', finishedAt: null, vendors: [], findings: [] };
  for (const [run, prevRun] of [
    [policyRun({ id: 'u1' }), previous],                                        // no schedule: not even asked
    [policyRun({ id: 'u2', schedule_id: 's1', trigger: 'manual' }), null],       // source run: nothing to compare
    [policyRun({ id: 'u3', schedule_id: 's1', trigger: 'manual' }), previous],   // a manual rerun gets the diff but no notice
  ]) {
    const store = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'browser' }]);
    let asked = 0;
    const alerts = [];
    store.previousRun = async () => { asked++; return prevRun; };
    store.recordScheduleAlert = async (...a) => { alerts.push(a); };
    await drain(store, scheduleProbes);
    assert.equal(store.run.status, 'done');
    assert.equal(asked, run.schedule_id ? 1 : 0);
    assert.equal(!!store.results.summary.diff, !!(run.schedule_id && prevRun));
    assert.deepEqual(alerts, []);
  }
});

test('a failing previous-run lookup or notice does not fail the run', async () => {
  const run = policyRun({ id: 'r6', schedule_id: 's1', trigger: 'scheduled' });
  const lookup = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'browser' }]);
  lookup.previousRun = async () => { throw new Error('db down'); };
  await drain(lookup, scheduleProbes);
  assert.equal(lookup.run.status, 'done');
  assert.equal(lookup.results.summary.diff, undefined);

  const notice = fakeStore(run, [{ site_role: 'target', path: '/', kind: 'browser' }]);
  notice.previousRun = async () => ({ id: 'p', finishedAt: null, vendors: [], findings: [] });
  notice.recordScheduleAlert = async () => { throw new Error('db down'); };
  await drain(notice, scheduleProbes);
  assert.equal(notice.run.status, 'done');
  assert.ok(notice.results.summary.diff);
});

test('the finished summary carries the public risk section (levels 1–4)', async () => {
  const probes = {
    fetchProbe: async () => fetchOk('/'),
    browserProbe: async (url) => ({ url, cmp: 'cookieyes', forms: [], pageMeta: { title: 'Home', h1: null, lang: 'en', referrerPolicy: null },
      states: [st('none', { requests: [req('https://www.facebook.com/tr/?id=1&ev=PageView&fbp=~', 'image')] }), st('reject'), st('accept')] }),
    openAuth: async () => null,
  };
  const store = fakeStore(policyRun({ id: 'r9' }), [{ site_role: 'target', path: '/', kind: 'fetch' }, { site_role: 'target', path: '/', kind: 'browser' }]);
  await drain(store, probes);
  const risk = store.results.summary.risk;
  assert.equal(risk.pagesTested, 1);
  assert.deepEqual(risk.observations.map((o) => [o.cls, o.level, o.host]), [['tracking_before_consent', 4, 'www.facebook.com']]);
});

const GA4_HIT = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=page_view&dl=~';
const probesWithGa4Hit = () => ({
  fetchProbe: async () => fetchOk('/'),
  browserProbe: async (url, states) => ({ url, cmp: 'cookieyes', forms: [], pageMeta: { title: 'IVF', h1: null, lang: 'sv', referrerPolicy: null },
    states: states.map((s) => st(s, { requests: [{ url: GA4_HIT }], cookies: [] })) }),
  openAuth: async () => null,
});

test('owner risk: flagged site → saved separately, suggestions written, summary has no owner data', async () => {
  const run = policyRun({ id: 'ro1', user_id: 'u1' });
  const store = fakeStore(run, [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  const saved = {};
  store.ownerRiskContext = async (r) => { assert.equal(r.user_id, 'u1'); return { siteId: 's1', preset: null, decisions: [] }; };
  store.saveOwnerRisk = async (runId, siteId, data) => { saved.owner = { runId, siteId, data }; };
  store.saveSensitiveSuggestions = async (siteId, rows) => { saved.suggestions = { siteId, rows }; };
  await drain(store, probesWithGa4Hit());
  assert.equal(saved.owner.runId, 'ro1');
  assert.equal(saved.owner.siteId, 's1');
  assert.ok(saved.owner.data.pages.some((p) => p.observations.some((o) => o.cls === 'sensitive_transfer')));
  assert.deepEqual(saved.suggestions.rows.map((r) => r.path_pattern), ['/ivf']);
  const summaryJson = JSON.stringify(store.results.summary);
  assert.ok(!summaryJson.includes('sensitive_transfer'));
  assert.ok(!summaryJson.includes('"suggestions"'));
});

test('owner risk: no context (unflagged or no site) → nothing written', async () => {
  const store = fakeStore(policyRun({ id: 'ro2', user_id: 'u1' }), [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  let wrote = false;
  store.ownerRiskContext = async () => null;
  store.saveOwnerRisk = async () => { wrote = true; };
  store.saveSensitiveSuggestions = async () => { wrote = true; };
  await drain(store, probesWithGa4Hit());
  assert.equal(wrote, false);
  assert.equal(store.run.status, 'done');
});

test('owner risk: a failing owner-risk store never fails the run', async () => {
  const store = fakeStore(policyRun({ id: 'ro3', user_id: 'u1' }), [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  store.ownerRiskContext = async () => { throw new Error('db down for https://x.example/?token=abc'); };
  store.saveOwnerRisk = async () => {};
  await drain(store, probesWithGa4Hit());
  assert.equal(store.run.status, 'done');
  assert.equal(store.failed, null);
});

test('store: getRun returns user_id', async () => {
  let selected = '';
  const db = { from() {
    const q = { select(cols) { selected = cols; return q; }, eq() { return q; },
      single() { return Promise.resolve({ data: { id: 'r1', mode: 'policy', target_url: 'https://a.example', user_id: 'u7' }, error: null }); } };
    return q;
  } };
  const run = await createStore(db).getRun('r1');
  assert.ok(selected.includes('user_id'));
  assert.equal(run.user_id, 'u7');
});
