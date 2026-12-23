// Comparison between AI Visibility runs (spec 2026-12-23-ai-visibility-schema-crawl-delta-design.md, point 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareAudits, formatDiff, overallChangeByUrl, previousAudit, recIdentity,
} from '../../supabase/functions/_shared/geo/audit-delta.ts';

const audit = (over = {}) => ({
  url: 'https://example.com/',
  created_at: '2026-12-20T10:00:00Z',
  score_version: 8,
  overall_score: 60,
  content_score: 60,
  technical_score: 70,
  schema_score: 40,
  crawler_score: 90,
  freshness_score: 50,
  citability_score: 55,
  citability_details: { reliable: true },
  findings: { scope: { mode: 'site' } },
  recommendations: [],
  ...over,
});

test('previousAudit picks the latest earlier run with the same URL, mode and version', () => {
  const current = audit({ created_at: '2026-12-23T10:00:00Z' });
  const older = audit({ created_at: '2026-12-10T10:00:00Z' });
  const newerEarlier = audit({ created_at: '2026-12-20T10:00:00Z' });
  const otherUrl = audit({ url: 'https://example.com/a', created_at: '2026-12-22T10:00:00Z' });
  const pageMode = audit({ created_at: '2026-12-22T11:00:00Z', findings: {} });
  const later = audit({ created_at: '2026-12-24T10:00:00Z' });
  const r = previousAudit([current, older, newerEarlier, otherUrl, pageMode, later], current);
  assert.equal(r.status, 'comparable');
  assert.equal(r.previous, newerEarlier);
});

test('previousAudit never compares across score model versions', () => {
  const current = audit({ created_at: '2026-12-23T10:00:00Z' });
  const v7 = audit({ created_at: '2026-12-20T10:00:00Z', score_version: 7 });
  const r = previousAudit([v7, current], current);
  assert.equal(r.status, 'other_version');
  assert.equal(r.previous, v7);
  assert.equal(previousAudit([current], current).status, 'none');
});

test('compareAudits matches recommendations on key + section, not on the issue text', () => {
  const prev = audit({
    recommendations: [
      { key: 'schema_same_as', priority: 'low', category: 'schema', issue: 'No sameAs (2 of 5 sampled pages)' },
      { key: 'thin_section', priority: 'medium', category: 'content', issue: 'Thin pages', section: '/blog' },
      { key: 'robots_noai', priority: 'low', category: 'crawler', issue: 'noai' },
    ],
  });
  const curr = audit({
    created_at: '2026-12-23T10:00:00Z',
    overall_score: 64,
    schema_score: 37,
    recommendations: [
      { key: 'schema_same_as', priority: 'low', category: 'schema', issue: 'No sameAs (3 of 5 sampled pages)' },
      { key: 'thin_section', priority: 'medium', category: 'content', issue: 'Thin pages', section: '/news' },
    ],
  });
  const d = compareAudits(prev, curr);
  assert.equal(d.stillOpen, 1);
  assert.deepEqual(d.resolved.map(recIdentity).sort(), ['robots_noai|', 'thin_section|/blog']);
  assert.deepEqual(d.added.map(recIdentity), ['thin_section|/news']);
  assert.deepEqual(d.scores.find((s) => s.label === 'GEO Score'), { label: 'GEO Score', before: 60, after: 64, diff: 4 });
  assert.equal(d.scores.find((s) => s.label === 'Schema').diff, -3);
});

test('keyless legacy recommendations match on the issue text', () => {
  const prev = audit({ recommendations: [{ priority: 'low', category: 'x', issue: 'Old issue' }] });
  const curr = audit({ recommendations: [{ priority: 'low', category: 'x', issue: 'Old issue' }] });
  assert.equal(compareAudits(prev, curr).stillOpen, 1);
});

test('citability is compared only when both runs are reliable', () => {
  const labels = (a, b) => compareAudits(a, b).scores.map((s) => s.label);
  assert.ok(labels(audit(), audit()).includes('Citability'));
  assert.ok(!labels(audit({ citability_details: { reliable: false } }), audit()).includes('Citability'));
  assert.ok(!labels(audit(), audit({ citability_score: null })).includes('Citability'));
});

test('formatDiff', () => {
  assert.equal(formatDiff(4), '+4');
  assert.equal(formatDiff(-3), '−3');
  assert.equal(formatDiff(0), '±0');
});

test('overallChangeByUrl: latest vs previous same-version, same-mode run; null otherwise', () => {
  const row = (url, created_at, overall_score, score_version = 8, mode = null) => ({ url, created_at, overall_score, score_version, mode });
  const m = overallChangeByUrl([
    row('https://example.com/a', '2026-12-10T00:00:00Z', 50),
    row('https://example.com/a', '2026-12-20T00:00:00Z', 58),
    row('https://example.com/a', '2026-12-01T00:00:00Z', 10),
    row('https://example.com/b', '2026-12-20T00:00:00Z', 70),
    row('https://example.com/b', '2026-12-10T00:00:00Z', 60, 7),
    row('https://example.com/', '2026-12-20T00:00:00Z', 70, 8, 'site'),
    row('https://example.com/', '2026-12-10T00:00:00Z', 60, 8, null),
    row('https://example.com/c', '2026-12-20T00:00:00Z', 70),
  ]);
  assert.equal(m.get('https://example.com/a'), 8);
  assert.equal(m.get('https://example.com/b'), null);
  assert.equal(m.get('https://example.com/'), null);
  assert.equal(m.get('https://example.com/c'), null);
});
