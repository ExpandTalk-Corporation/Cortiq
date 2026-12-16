// tests/foundation/setup-onboarding.test.mjs — Setup tab guide/status (spec 2026-12-04)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setupMode, readStoredSetup, writeStoredSetup } from '../../src/lib/setupMode.ts';
import { buildAiInstallPrompt, TRACKER_SESSION_KEYS } from '../../src/lib/aiInstallPrompt.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('setupMode: guide only when no source has data and the snippet was never seen', () => {
  assert.equal(setupMode({}), 'guide');
  assert.equal(setupMode({ signals: [{ count_28d: 0 }, { count_28d: 0 }] }), 'guide');
  assert.equal(setupMode({ signals: [{ count_28d: 0 }, { count_28d: 3 }] }), 'status');
  assert.equal(setupMode({ snippetSeenAt: '2026-12-01T00:00:00Z' }), 'status');
  assert.equal(setupMode({ everHadData: true }), 'status', 'a site idle for 28+ days is still not new');
});

test('stored setup: round trip, junk and blocked storage never throw', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  writeStoredSetup('s1', { platform: 'ai', step: 4 }, storage);
  assert.deepEqual(readStoredSetup('s1', storage), { platform: 'ai', step: 4 });
  assert.deepEqual(readStoredSetup('s2', storage), {});
  mem.set('cortiq.setup.s3', '{"platform":"joomla","step":9}');
  assert.deepEqual(readStoredSetup('s3', storage), {});
  mem.set('cortiq.setup.s4', 'not json');
  assert.deepEqual(readStoredSetup('s4', storage), {});
  const blocked = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.deepEqual(readStoredSetup('s1', blocked), {});
  assert.doesNotThrow(() => writeStoredSetup('s1', {}, blocked));
});

test('AI prompt: carries the snippet verbatim and the consent contract the tracker reads', () => {
  const snippet = '<script>window.cortiqConfig = { siteId: "x" };</script>\n<script src="https://o.test/cortiq.js" defer></script>';
  const prompt = buildAiInstallPrompt({ snippet, consentSetup: 'own-cmp', scriptOrigin: 'https://o.test', apiBase: 'https://api.test/functions/v1' });
  assert.ok(prompt.includes(snippet));
  for (const s of ['site_cookie_consent', 'siteConsentUpdated', 'policyVersion', 'expiresAt', 'https://o.test', 'https://api.test']) {
    assert.ok(prompt.includes(s), `prompt names ${s}`);
  }
  const loader = read('src/lib/consent-loader.js');
  assert.ok(loader.includes('site_cookie_consent') && loader.includes('siteConsentUpdated'), 'the loader reads the same names');
});

test('AI prompt: every session key it tells the site to clear exists in the tracker', () => {
  const tracker = read('public/spa-tracking.js');
  for (const k of TRACKER_SESSION_KEYS) assert.ok(tracker.includes(k), `${k} in spa-tracking.js`);
});

test('Setup tab: removed blocks stay removed, markets tab is wired', () => {
  const tab = read('src/components/dashboard/tabs/SetupTab.tsx');
  for (const gone of ['AgentMacroManager', 'AnalyticsServiceImpl', 'PLUGIN_VERSION', 'SetupHealthCheck']) {
    assert.equal(tab.includes(gone), false, `${gone} is not on the Setup tab`);
  }
  const tabs = read('src/components/dashboard/DashboardTabs.tsx');
  assert.match(tabs, /<TabsContent value="markets"/);
  assert.match(tabs, /<TabsContent value="setup"/);
});
