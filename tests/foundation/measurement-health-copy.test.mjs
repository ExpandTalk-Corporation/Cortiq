import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, SIGNALS, checkSentence, compareVersions, trackerVersionStatus } from '../../supabase/functions/_shared/measurement-health.ts';
import { CONVERSION_ALERT_KINDS } from '../../supabase/functions/_shared/conversion-alerts.ts';

const EVIDENCE = {
  uptime: { open: [], checked_at: '2026-11-19T11:00:00Z', snippet_version: null, snippet_seen_at: null },
  pipelines: { open: [{ pipeline: 'page_views' }] },
  goals_configured: { goals: 0 },
  goal_health: { sessions_30d: 10, primary_goals: 2, goals: [{ id: 'g1', name: 'signup', hits_30d: 0, issue: 'silent' }, { id: 'g2', name: 'engaged', hits_30d: 4, issue: 'fires_too_often' }] },
  consent_rate: { choices_7d: 30, choices_prior_28d: 40, rate_7d: 63.3, rate_prior_28d: 80 },
  conversions: { open: [{ kind: 'goal_silent' }] },
  aggregate_engagement: { visits_7d: 280, engagement_ms_7d: 0, min_visits: 50, measured_since: null, last_measured: null,
    snippet_version: null, reason: 'never_measured', confidence: 'suspected' },
};

test('every check key has a label, a fix tab and a sentence for every status', () => {
  for (const key of Object.keys(CHECKS)) {
    for (const status of ['ok', 'warning', 'broken', 'unknown']) {
      const s = checkSentence({ key, status, evidence: EVIDENCE[key] });
      assert.ok(s.length > 10 && !s.includes('undefined') && !s.includes('NaN'), `${key}/${status}: ${s}`);
    }
  }
  assert.deepEqual(Object.keys(CHECKS), ['uptime', 'pipelines', 'goals_configured', 'goal_health', 'consent_rate', 'conversions', 'aggregate_engagement']);
  assert.equal(Object.keys(SIGNALS).length, 10);
  assert.equal(Object.keys(CONVERSION_ALERT_KINDS).length, 3);
});

test('sentences carry their evidence', () => {
  assert.equal(checkSentence({ key: 'goal_health', status: 'warning', evidence: EVIDENCE.goal_health }),
    'No conversions in 30 days: signup. Fires on more than 30% of sessions: engaged. More than one primary goal (2).');
  assert.equal(checkSentence({ key: 'consent_rate', status: 'warning', evidence: EVIDENCE.consent_rate }),
    'Analytics acceptance fell to 63.3% in the last 7 days from 80% in the 28 days before. Check the banner and its texts.');
  assert.equal(checkSentence({ key: 'consent_rate', status: 'unknown', evidence: { choices_7d: 3, choices_prior_28d: 12, rate_7d: 100, rate_prior_28d: 50 } }),
    'Too few consent choices to compare (3 in the last 7 days, 12 in the 28 days before; 30 needed in each).');
});

const MANIFEST = { latest: '5.5.16', versions: { '5.5.13': { securityFix: false }, '5.5.14': { securityFix: true }, '5.5.15': { securityFix: false }, '5.5.16': { securityFix: false } } };

test('tracker version: latest, older, missed security fix, unknown', () => {
  assert.ok(compareVersions('5.5.9', '5.5.13') < 0 && compareVersions('5.10.0', '5.9.9') > 0 && compareVersions('5.5.16', '5.5.16') === 0);
  assert.equal(trackerVersionStatus(null, MANIFEST), null);
  assert.equal(trackerVersionStatus('5.5.16', MANIFEST).status, 'ok');
  assert.deepEqual(trackerVersionStatus('5.5.15', MANIFEST), { status: 'warning', message: 'Tracker 5.5.15 on the home page; the latest is 5.5.16.' });
  assert.deepEqual(trackerVersionStatus('5.5.13', MANIFEST), { status: 'broken', message: 'Tracker 5.5.13 on the home page misses the security fix in 5.5.14; the latest is 5.5.16. Update the plugin or the pinned snippet.' });
  assert.equal(trackerVersionStatus('5.5.9', MANIFEST).status, 'broken', 'older than any manifest entry still sees the fix');
});

test('aggregate engagement: suspected vs confirmed, stopped, too little traffic, measured since', () => {
  const e = EVIDENCE.aggregate_engagement;
  const say = (status, ev) => checkSentence({ key: 'aggregate_engagement', status, evidence: { ...e, ...ev } });
  assert.equal(say('warning', {}),
    'Suspected measurement gap: no engagement time across 280 visits in the last 7 days. Engagement time needs the aggregate beacon from 5.5.9; the version on the site could not be read. Average engagement time shows "Not measured" until it arrives.');
  assert.equal(say('warning', { confidence: 'confirmed', snippet_version: '5.5.8' }),
    'No engagement time: the home page loads tracker 5.5.8, and engagement time needs 5.5.9 or later. Update the snippet or the plugin.');
  assert.equal(say('warning', { reason: 'stopped', measured_since: '2026-11-17', last_measured: '2026-11-27' }),
    'Suspected measurement gap: engagement time arrived until 2026-11-27, but none across 280 visits in the last 7 days. Check that the site still loads the same beacon.');
  assert.equal(say('unknown', { visits_7d: 12, reason: null, confidence: null }),
    'Too few aggregate visits to judge engagement time (12 in the last 7 days; 50 needed).');
  assert.equal(say('ok', { engagement_ms_7d: 9000, measured_since: '2026-12-08', reason: null, confidence: null }),
    'Engagement time arrives. Measured since 2026-12-08; earlier periods have no engagement time and are not comparable.');
});
