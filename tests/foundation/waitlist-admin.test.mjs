// Waitlist manager: mounted for platform admins only, counts not tied to the active filter, review is attributed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync('src/components/dashboard/WaitlistManager.tsx', 'utf8');
const tab = readFileSync('src/components/dashboard/tabs/MarketsTab.tsx', 'utf8');

test('mounted, and renders nothing for non-admins', () => {
  assert.match(tab, /<WaitlistManager \/>/);
  assert.match(ui, /useIsPlatformAdmin\(\)/);
  assert.match(ui, /if \(!isAdmin\) return null;/);
});

test('counts come from all rows, not from a status-filtered query', () => {
  assert.doesNotMatch(ui, /\.eq\('status'/);
});

test('a review records who reviewed it and the note', () => {
  assert.match(ui, /reviewed_by: user\?\.id/);
  assert.match(ui, /notes: note \?/);
});
