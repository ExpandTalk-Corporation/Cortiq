// tests/foundation/builtin-segments.test.mjs
// The built-in segment rules live in SQL; these tests keep them in step with the names in
// the UI and with the lists the Ads, Social media and AI referral views already use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { BUILTIN_SEGMENTS, SEGMENT_PRESETS, builtinSegment, builtinSegmentId } from '../../src/lib/dashboard/builtinSegments.ts';
import { PAID_MEDIUMS } from '../../src/lib/paidMediums.ts';
import { traffic } from '../../src/ontology/traffic.ts';

const sql = readFileSync('supabase/migrations/20261109000003_builtin_segments.sql', 'utf8');
const fn = sql.slice(sql.indexOf('FUNCTION public.builtin_segment_match'), sql.indexOf('GRANT EXECUTE'));

test('every UI segment has a SQL rule and vice versa', () => {
  const sqlKeys = [...fn.matchAll(/WHEN '([a-z]+)'\s+THEN/g)].map((m) => m[1]).sort();
  assert.deepEqual(sqlKeys, BUILTIN_SEGMENTS.map((s) => s.key).sort());
});

test('paid uses the same mediums as Ads', () => {
  const latest = readFileSync('supabase/migrations/20261231200044_paid_segment_mediums.sql', 'utf8');
  const list = latest.match(/v\.med IN \(([^)]+)\)/)[1].split(',').map((m) => m.trim().replace(/'/g, ''));
  assert.deepEqual(list, [...PAID_MEDIUMS]);
});

test('social uses the Social media tab\'s rule, matched on the host', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
    const rules = readFileSync('supabase/migrations/20261117000002_social_overview.sql', 'utf8');
    await db.exec(rules.slice(rules.indexOf('CREATE OR REPLACE FUNCTION public.is_social_medium'), rules.indexOf('CREATE OR REPLACE FUNCTION public.is_paid_social_medium')));
    const latest = readFileSync('supabase/migrations/20261231200045_social_host_rule.sql', 'utf8');
    await db.exec(latest.slice(0, latest.indexOf('-- From 20261231200013')));
    const social = async (ref, src = null, med = null) =>
      (await db.query(`SELECT public.builtin_segment_match('social', 'desktop', $1, $2, $3) AS r`, [ref, src, med])).rows[0].r;
    for (const ref of ['https://www.netflix.com/', 'https://yandex.com/', 'https://box.com/x', 'https://reddit.co/x', 'https://example.test/?u=https://t.co/a', 'https://example.test/x.com', null, '']) {
      assert.equal(await social(ref), false, String(ref));
    }
    for (const ref of ['https://x.com/a', 'https://t.co/abc', 'https://l.facebook.com/l.php', 'android-app://com.linkedin.android/', 'https://bsky.app/']) {
      assert.equal(await social(ref), true, ref);
    }
    assert.equal(await social(null, 'IG'), true);
    assert.equal(await social(null, 'newsletter', 'paid-social'), true);
    assert.equal(await social(null, 'netflix'), false);
  } finally { await db.close(); }
  const daily = readFileSync('supabase/migrations/20261231200045_social_host_rule.sql', 'utf8');
  assert.doesNotMatch(daily, /ILIKE/);
  assert.match(daily, /AND \(public\.social_network\(ts\.referrer, ts\.utm_source\) IS NOT NULL OR public\.is_social_medium\(ts\.utm_medium\)\)/);
});

test('AI referrals cover every AI search referral in the traffic ontology', () => {
  for (const id of traffic.ai_search_referral.children) {
    for (const host of traffic[id].referrerPatterns ?? []) assert.ok(fn.includes(host.replace(/\./g, '\\.')), host);
    for (const src of traffic[id].utmSources ?? []) assert.match(fn, new RegExp(`\\^\\([a-z|]*${src}`), src);
  }
});

test('the overview applies built-in segments through the shared rule', () => {
  assert.match(sql, /f->>'field' = 'builtin'\s+THEN public\.builtin_segment_match\(/);
});

test('segment ids round-trip and presets name real segments', () => {
  assert.equal(builtinSegment(builtinSegmentId('ai')).key, 'ai');
  assert.equal(builtinSegment('builtin:nope'), null);
  assert.equal(builtinSegment('6f1c0f52-uuid'), null);
  for (const p of SEGMENT_PRESETS) assert.ok(BUILTIN_SEGMENTS.some((s) => s.key === p.segment), p.id);
});
