// P-a/b/c: the GTM container audit privacy blurb must live in its own section (not inside the server/edge
// logs section, which is about a different data flow), must mention the audit engine version, and must say
// where counters are untouched rather than implying nothing about the request is ever logged anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../src/content/privacy.ts', import.meta.url), 'utf8');

const LOGS = "heading: '6.2 Server and edge logs";
const TOOLS = "heading: '7. Public tools'";
const NEXT = "heading: '8. ";

test('the GTM container audit has its own section after the server logs', () => {
  const iLogs = src.indexOf(LOGS);
  const iTools = src.indexOf(TOOLS);
  const iNext = src.indexOf(NEXT);
  assert.ok(iLogs > 0 && iTools > iLogs && iNext > iTools, 'expected order 6.2 < 7 < 8');
  const gtmBox = src.indexOf('GTM container audit');
  assert.ok(gtmBox > iTools && gtmBox < iNext, 'GTM container audit text must be inside section 7');
});

test('the GTM container audit box names the audit engine version and the counters', () => {
  const box = src.slice(src.indexOf('GTM container audit'), src.indexOf(NEXT));
  assert.match(box, /audit engine version/);
  assert.match(box, /are stored\s+in the counters/);
});
