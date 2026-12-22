// BYOK: the card is mounted where the AI assistant's "no key" error points (Settings → Integrations),
// and its copy matches how the key is used (ai-assistant + geo-analyze need it; insights use CortIQ's key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const tab = readFileSync('src/components/dashboard/tabs/ExternalIntegrationsTab.tsx', 'utf8');
const card = readFileSync('src/components/dashboard/AnthropicKeySettings.tsx', 'utf8');
const assistant = readFileSync('supabase/functions/ai-assistant/index.ts', 'utf8');

test('the BYOK card is mounted in Settings → Integrations', () => {
  assert.match(tab, /<AnthropicKeySettings selectedSite=\{selectedSite\} \/>/);
  assert.match(assistant, /Settings → Integrations/);
});

test('the card never promises a shared platform key fallback', () => {
  assert.doesNotMatch(card, /shared key|platform's shared|Platform shared/i);
});

test('only the account owner gets the save and remove controls', () => {
  assert.match(card, /setIsOwner\(user\?\.id === site\.company_id\)/);
  assert.match(card, /disabled=\{!isOwner \|\| saving/);
  assert.match(card, /saved && isOwner &&/);
});
