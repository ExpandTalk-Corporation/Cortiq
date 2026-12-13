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
