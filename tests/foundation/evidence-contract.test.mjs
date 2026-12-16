// Evidence contract (spec 2026-12-16 §6): one fixture per existing source shows the shape PR 2's adapters must
// produce; direct evidence is observed, confirmed and from a listed rule; subjects never carry raw values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLLECTORS, DIRECT_EVIDENCE_RULES, EVIDENCE_SCHEMA_VERSION, isDiagnosticEvidence }
  from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { SERIES } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const RUN = '00000000-0000-4000-9000-000000000001';
const base = { period: { from: '2026-12-01', to: '2026-12-01' }, rulesVersion: 'mi-1' };

// A Tracking Check finding { checkKey: 'tags.expected', status: 'fail', evidence: { pages: ['/contact'] } }.
const trackingCheck = {
  ...base, id: 'e1', kind: 'tracking_check_finding', source: 'tracking_check',
  subject: { collector: 'tracker', page: '/contact', checkKey: 'tags.expected' },
  level: 'observed', confidence: 'confirmed', ruleId: 'tracking_check.tags.expected', direct: true,
  refs: [{ table: 'tracking_check_runs', id: RUN }],
};
// A measurement health check { key: 'uptime', status: 'broken' }.
const healthCheck = {
  ...base, id: 'e2', kind: 'health_check', source: 'measurement_health', subject: { checkKey: 'uptime' },
  level: 'observed', confidence: 'suspected', ruleId: 'health.uptime',
};
// An open uptime_alerts row { kind: 'down' }.
const uptime = {
  ...base, id: 'e3', kind: 'existing_alert', source: 'uptime_alerts', subject: { collector: 'tracker' },
  level: 'observed', confidence: 'confirmed', ruleId: 'uptime.down', direct: true,
  refs: [{ table: 'uptime_alerts', id: '42' }],
};

test('schema version is 2', () => assert.equal(EVIDENCE_SCHEMA_VERSION, 2));

test('fixtures from each existing source pass the shape check', () => {
  for (const e of [trackingCheck, healthCheck, uptime]) assert.ok(isDiagnosticEvidence(e), e.kind);
});

test('direct evidence is observed, confirmed and from a listed rule', () => {
  assert.ok(!isDiagnosticEvidence({ ...uptime, level: 'inferred', confidence: 'suspected' }));
  assert.ok(!isDiagnosticEvidence({ ...uptime, level: 'configuration' }));
  assert.ok(!isDiagnosticEvidence({ ...uptime, confidence: 'suspected' }));
  assert.ok(!isDiagnosticEvidence({ ...healthCheck, confidence: 'confirmed', direct: true }), 'health.* is not direct');
  assert.ok(!isDiagnosticEvidence({ ...uptime, direct: 'yes' }));
  assert.ok(isDiagnosticEvidence({ ...uptime, direct: false }));
});

test('page is a path without query or fragment; collector is known', () => {
  const sub = (s) => ({ ...trackingCheck, subject: { ...trackingCheck.subject, ...s } });
  assert.ok(!isDiagnosticEvidence(sub({ page: '/contact?q=x' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: '/contact#top' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: 'https://example.test/contact' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: '' })));
  assert.ok(!isDiagnosticEvidence(sub({ collector: 'gtm' })));
  assert.ok(!isDiagnosticEvidence(sub({ checkKey: '' })));
});

test('every series collector is a known collector', () => {
  for (const d of Object.values(SERIES)) assert.ok(COLLECTORS.includes(d.collector), d.collector);
});

test('each direct Tracking Check rule names a check key the engine emits', () => {
  const tags = readFileSync(new URL('../../supabase/functions/_shared/tracking-check/assess/tags.ts', import.meta.url), 'utf8');
  for (const r of DIRECT_EVIDENCE_RULES.filter((x) => x.startsWith('tracking_check.'))) {
    assert.ok(tags.includes(`'${r.slice('tracking_check.'.length)}'`), r);
  }
});
