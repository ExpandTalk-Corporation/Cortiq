// An aggregate-only site without server-side measurement has no AI source: the Overview must say
// "Not measured" / "Not comparable" instead of "0 ▼100%".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiVisitsStatus } from '../../src/lib/aiMeasurement.ts';

test('no AI source in the period → not measured', () => {
  assert.equal(aiVisitsStatus({ currentAi: 0, consentedVisits: 0, serverHits: 0 }), 'not_measured');
  assert.equal(aiVisitsStatus({ currentAi: 0, consentedVisits: 0, serverHits: 3 }), 'measured', 'server adapter reports');
  assert.equal(aiVisitsStatus({ currentAi: 0, consentedVisits: 12, serverHits: 0 }), 'measured', 'browser layer could run');
  assert.equal(aiVisitsStatus({ currentAi: 4, consentedVisits: 0, serverHits: 0 }), 'measured');
});

test('KpiRow renders Not measured and Not comparable instead of a delta', () => {
  const kpi = readFileSync(new URL('../../src/components/dashboard/overview/KpiRow.tsx', import.meta.url), 'utf8');
  assert.match(kpi, /aiVisitsStatus\(/);
  assert.match(kpi, /Not measured/);
  assert.match(kpi, /Not comparable/);
});
