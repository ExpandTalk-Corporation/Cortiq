// tests/foundation/visitor-labels.test.mjs
// A sum of daily distinct visitors over a range is not "unique visitors": someone who returns on
// two days counts twice. Cookie-free sessions carry no visitor ID, so their distinct session IDs
// are not visitors either. Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('aggregate visitor sums are labelled as daily sums', () => {
  for (const f of [
    'src/components/dashboard/overview/AggregateOverview.tsx',
    'src/components/dashboard/tabs/SocialMediaTab.tsx',
    'src/components/dashboard/ai/AggregateAIReferrals.tsx',
  ]) {
    const src = read(f);
    assert.match(src, /Daily visitors \(sum\)/, f);
    assert.doesNotMatch(src, /['>]\s*(Unique )?Visitors\s*['<]/i, `${f}: bare "Visitors" label on a sum of daily uniques`);
  }
});

test('per-day uniques summed over a range are not called unique visitors', () => {
  assert.match(read('src/components/dashboard/ServerLogAnalytics.tsx'), /Daily visitors \(sum, est\.\)/);
  assert.doesNotMatch(read('src/components/dashboard/ServerLogAnalytics.tsx'), /Unique Visitors/i);
  assert.match(read('src/components/dashboard/ConsentImpact.tsx'), /daily uniques \(sum\)/);
});

test('cookie-free tab does not call distinct session IDs unique visitors', () => {
  const src = read('src/components/dashboard/tabs/CookiefreeAnalyticsTab.tsx');
  assert.doesNotMatch(src, /Unique Visitors/i);
  assert.match(src, /Distinct session IDs/);
});
