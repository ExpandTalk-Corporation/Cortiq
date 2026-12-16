import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { METHODS, DETECTED_ONLY_METHODS, isMethod } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { PURPOSES, COLLECTOR_PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { BASELINE, CATEGORY, SHARING_PURPOSES } from '../../supabase/functions/_shared/jurisdiction/baseline.ts';
import { decide } from '../../supabase/functions/_shared/jurisdiction/decide.ts';
import { PURPOSE_LABEL } from '../../src/lib/marketStatus.ts';
import { effectiveByMarket } from '../../src/lib/effectiveByMarket.ts';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('methods: closed list from spec §7.2; device_signals is detected only', () => {
  assert.deepEqual([...METHODS], ['cookie_or_storage', 'ip_address', 'click_id', 'hashed_contact', 'server_upload', 'device_signals']);
  assert.deepEqual([...DETECTED_ONLY_METHODS], ['device_signals']);
  assert.equal(isMethod('hashed_contact'), true);
  assert.equal(isMethod('enhanced_conversions'), false, 'Enhanced Conversions is not a method');
  assert.equal(isMethod(undefined), false);
});

test('new purposes: ad_measurement and ad_personalization start at opt-in, marketing, sharing; EC is not a purpose', () => {
  for (const p of ['ad_measurement', 'ad_personalization']) {
    assert.ok(PURPOSES.includes(p), p);
    assert.ok(!COLLECTOR_PURPOSES.includes(p), `${p} has no collector yet`);
    assert.equal(BASELINE[p], 'needs_opt_in', p);
    assert.equal(CATEGORY[p], 'marketing', p);
    assert.ok(SHARING_PURPOSES.has(p), p);
    assert.ok(PURPOSE_LABEL[p], p);
  }
  assert.ok(!PURPOSES.includes('enhanced_conversions'));
  assert.ok(!PURPOSES.includes('retargeting'), 'v2 retargeting is named ad_personalization (PR #214)');
});

test('new purposes under GPC: never permitted, even with marketing consent', () => {
  for (const purpose of ['ad_measurement', 'ad_personalization']) {
    const d = decide({
      visitor: { country: 'US', region: 'CA', geoSource: 'ip' }, customer: { establishment: 'US', markets: ['us_ca'], appliesLaws: {} },
      purpose, signals: { consent: { analytics: true, marketing: true }, evidence: 'ledger', gpc: true },
      technique: { storage: 'none', identifiers: 'none' }, exceptions: [],
    });
    assert.equal(d.permit, false, purpose);
    assert.equal(d.reason, 'gpc', purpose);
  }
});

test('collector-facing lists stay on the five wired purposes (public pages and banner response unchanged)', () => {
  assert.deepEqual([...COLLECTOR_PURPOSES], ['statistics', 'conversion', 'attribution', 'ad_platform_sharing', 'agent_measurement']);
  const rows = effectiveByMarket({ customer: null, tighten: {} });
  assert.deepEqual([...new Set(rows.map((r) => r.purpose))], [...COLLECTOR_PURPOSES]);
  assert.match(read('../../src/components/dashboard/jurisdiction/TightenControls.tsx'), /COLLECTOR_PURPOSES\.map/);
  assert.match(read('../../supabase/functions/geo-check/index.ts'), /for \(const purpose of COLLECTOR_PURPOSES\)/);
  assert.doesNotMatch(read('../../src/lib/marketStatus.ts'), /\bPURPOSES\.(filter|length)/);
});
