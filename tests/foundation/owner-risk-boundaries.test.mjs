// Spec 2026-12-12 §5/§7: owner-only sensitivity data stays on logged-in, gated surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(f, 'utf8');

test('the Sensitive pages card renders nothing unless privacy_risk_enabled is true', () => {
  const src = read('src/components/dashboard/setup/SensitivePagesSetting.tsx');
  assert.match(src, /usePrivacyRiskEnabled\(/);
  assert.match(src, /if \(!enabled\.data\) return null;/);
  assert.match(src, /PREVIEW_NOTE/);
});

test('hooks read sensitivity data only through RLS-protected tables and the gate RPC', () => {
  const src = read('src/hooks/usePrivacyRisk.ts');
  assert.match(src, /rpc\('privacy_risk_enabled'/);
  assert.doesNotMatch(src, /functions\.invoke/, 'no edge function path that could bypass RLS');
});

test('shared/public surfaces never reach owner-only data (Review Focus 4)', () => {
  const FORBIDDEN = /owner_risk|OwnerRisk|owner-risk|site_sensitive_paths|privacy_risk|usePrivacyRisk|sensitive_industry/;
  for (const f of [
    'supabase/functions/tracking-check-report/index.ts',
    'src/pages/TrackingCheckShared.tsx',
    'src/components/tracking-check/ReportView.tsx',
    'src/components/tracking-check/RiskSectionView.tsx',
    'supabase/functions/_shared/tracking-check/risk-section.ts',
    'src/lib/trackingCheckXlsx.ts',
  ]) assert.doesNotMatch(read(f), FORBIDDEN, f);
});

test('the run page mounts the owner section outside ReportView, and the section carries the required copy', () => {
  const page = read('src/pages/TrackingCheckRun.tsx');
  assert.match(page, /<OwnerRiskSection runId=\{runId\} \/>/);
  const view = read('src/components/tracking-check/OwnerRiskSection.tsx');
  for (const name of ['scopeLine', 'PREVIEW_NOTE', 'UNCONFIRMED_NOTE', 'ACCEPT_STATE_NOTE', 'EVENT_NOTE', 'UNDETERMINED_NOTE', 'DECISIONS_NOTE', 'OWNER_RISK_DISCLAIMER']) {
    assert.match(view, new RegExp(name), name);
  }
  assert.doesNotMatch(view, /no sensitive transfers/i);
});

test('final review: owner view says who confirmed, and uses the owner disclaimer (jurist suggestions 1 and 5)', () => {
  const view = read('src/components/tracking-check/OwnerRiskSection.tsx');
  assert.match(view, /\(confirmed by you\)/);
  assert.doesNotMatch(view, /\{RISK_DISCLAIMER\}/);
});
