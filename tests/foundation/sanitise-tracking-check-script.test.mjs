import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCleanup, applyPlan } from '../../scripts/security/sanitise-tracking-check.mjs';

test('plans updates only for rows that change, counts email hits, never returns raw values', () => {
  const dirty = { url: 'https://a.example/?e=anna%40example.se', cmp: null, forms: [], states: [] };
  const clean = { url: 'https://a.example/', cmp: null, forms: [], states: [] };
  const plan = planCleanup({
    observations: [{ id: 'o1', data: dirty }, { id: 'o2', data: clean }],
    findings: [{ id: 'f1', evidence: { pages: ['/'], details: ['https://x.example/a.js?k=tok'] } }],
  });
  assert.deepEqual(plan.observations.map((o) => o.id), ['o1']);
  assert.equal(plan.counts.emailHits, 1);
  assert.equal(plan.findings[0].evidence.details[0], 'https://x.example/a.js?k=~');
  assert.doesNotMatch(JSON.stringify(plan), /anna/);
});

test('finding evidence with an email in a query value counts as an email hit', () => {
  const plan = planCleanup({
    observations: [],
    findings: [{ id: 'f1', evidence: { pages: ['/'], details: ['https://x.example/?e=anna%40example.se'] } }],
  });
  assert.equal(plan.counts.emailHits, 1);
  assert.equal(plan.counts.findingsChanged, 1);
  assert.equal(plan.findings[0].evidence.details[0], 'https://x.example/?e=~email');
  assert.doesNotMatch(JSON.stringify(plan), /anna/);
});

test('a row that already contains ~email is left unplanned and adds no new hits', () => {
  const already = { pages: ['/'], details: ['note: value was masked to ~email in a previous run'] };
  const plan = planCleanup({
    observations: [],
    findings: [{ id: 'f1', evidence: already }],
  });
  assert.deepEqual(plan.findings, []);
  assert.equal(plan.counts.findingsChanged, 0);
  assert.equal(plan.counts.emailHits, 0);
});

test('applyPlan counts applied updates and reports a safe failure on error', async () => {
  const db = {
    from(table) {
      return {
        update() {
          return {
            eq(_col, id) {
              if (table === 'tracking_check_findings' && id === 'f2') {
                return Promise.resolve({ error: { code: '23505', message: 'duplicate key value violates unique constraint anna@example.se' } });
              }
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  };
  const plan = {
    observations: [{ id: 'o1', data: { a: 1 } }],
    findings: [{ id: 'f1', evidence: { a: 1 } }, { id: 'f2', evidence: { a: 2 } }],
  };
  const result = await applyPlan(db, plan);
  assert.deepEqual(result, { applied: 2, planned: 3, failedAt: 'findings', code: '23505' });
  assert.doesNotMatch(JSON.stringify(result), /anna/);
});

test('applyPlan reports a clean result with no failedAt/code when every update succeeds', async () => {
  const db = { from: () => ({ update: () => ({ eq: () => Promise.resolve({ error: null }) }) }) };
  const plan = { observations: [{ id: 'o1', data: {} }], findings: [{ id: 'f1', evidence: {} }] };
  const result = await applyPlan(db, plan);
  assert.deepEqual(result, { applied: 2, planned: 2 });
});

test('applyPlan falls back to update_failed and never surfaces the error message', async () => {
  const db = {
    from: () => ({
      update: () => ({ eq: () => Promise.resolve({ error: { message: 'contains secret@example.se' } }) }),
    }),
  };
  const plan = { observations: [{ id: 'o1', data: {} }], findings: [] };
  const result = await applyPlan(db, plan);
  assert.deepEqual(result, { applied: 0, planned: 1, failedAt: 'observations', code: 'update_failed' });
  assert.doesNotMatch(JSON.stringify(result), /secret@example\.se/);
});
