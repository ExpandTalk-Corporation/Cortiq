import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCleanup } from '../../scripts/security/sanitise-tracking-check.mjs';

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
