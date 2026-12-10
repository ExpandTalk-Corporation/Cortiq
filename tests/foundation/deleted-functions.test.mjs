// Edge Functions removed on 2026-12-04 (security debt: no caller, open endpoints, or a broken cron).
// Fails if one comes back as a folder, a config.toml block or a cron schedule in a newer migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const DELETED = [
  'ab-test-calculator',
  'analytics-content',
  'analyze-website',
  'behavioral-monitor',
  'check-subscription',
  'create-checkout',
  'data-retention',
  'enterprise-contact',
  'event-debugger',
  'first-party-proxy',
  'funnel-analyzer',
  'gdpr-data-cleanup',
  'geolocation-lookup',
  'navigation-sync',
  'supabase-detected-cookies',
  'track-navigation',
];

const config = readFileSync('supabase/config.toml', 'utf8');

for (const name of DELETED) {
  test(`${name} stays deleted`, () => {
    assert.equal(existsSync(`supabase/functions/${name}`), false, `supabase/functions/${name} exists again`);
    assert.doesNotMatch(config, new RegExp(`^\\[functions\\.${name}\\]`, 'm'), `config.toml has [functions.${name}]`);
  });
}

test('no frontend code invokes a deleted function', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name)) files.push(p);
    }
  };
  walk('src');
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const name of DELETED) {
      assert.doesNotMatch(src, new RegExp(`invoke\\(\\s*['"\`]${name}['"\`]|functions/v1/${name}\\b`), `${f} calls ${name}`);
    }
  }
});

test('gdpr-data-cleanup cron is replaced by the database-only retention job', () => {
  const sql = readFileSync('supabase/migrations/20261231200002_gdpr_log_retention.sql', 'utf8');
  assert.match(sql, /cron\.unschedule\('gdpr-data-cleanup'\)/);
  assert.match(sql, /FROM cron\.job WHERE jobname = 'gdpr-data-cleanup'/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.run_gdpr_log_retention\(\)/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.run_gdpr_log_retention\(\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /cron\.schedule\('gdpr-log-retention'/);
  for (const table of ['cookie_consents', 'data_requests', 'consent_validations', 'dashboard_insights', 'form_sessions']) {
    assert.match(sql, new RegExp(`delete from ${table}\\b`), table);
  }
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /YOUR_SUPABASE_ANON_KEY|net\.http_post/);
});

test('no migration after the replacement schedules gdpr-data-cleanup again', () => {
  const later = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql') && f > '20261230000001' && f !== '20261231200002_gdpr_log_retention.sql');
  for (const f of later) {
    assert.doesNotMatch(readFileSync(`supabase/migrations/${f}`, 'utf8'), /cron\.schedule\(\s*'gdpr-data-cleanup'/, f);
  }
});

test('permissive write policies are dropped and direct writes revoked', () => {
  const sql = readFileSync('supabase/migrations/20261231200001_drop_permissive_write_policies.sql', 'utf8');
  for (const policy of [
    'bot_hourly_stats_service_insert',
    'bot_hourly_stats_service_update',
    'agent_spans_service_insert',
    'agent_hourly_stats_service_upsert',
    'canary_hits_service_insert',
    'Service role full access to ai_conversion_goals',
    'System can manage user identities',
    'System can insert audit logs',
  ]) {
    assert.match(sql, new RegExp(`DROP POLICY IF EXISTS "${policy}"`), policy);
  }
  assert.match(sql, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public\.%I FROM anon, authenticated/);
  assert.doesNotMatch(sql, /CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)/);
});
