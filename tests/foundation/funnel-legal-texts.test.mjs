// tests/foundation/funnel-legal-texts.test.mjs
// Funnel engine spec §4: Privacy §5 and the DPA name the step order within a visit; the customer template matches;
// no copy claims completeness.
//
// Task 13 is split in two rounds. This round (part A) writes the Privacy/DPA/GDPR.md texts, CLAUDE.md and the
// runbook's Release section; the jurist review is dispatched separately afterward. The "jurist review is on file"
// test from the task brief is added in round 2, together with `docs/legal/2026-12-funnel-engine-review.md` — do
// not add it here before that file exists, or the suite goes red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('Privacy §5 names funnel steps per visit', () => {
  const privacy = read('src/pages/Privacy.tsx');
  const s5 = privacy.slice(privacy.indexOf('5. Visitor Analytics'), privacy.indexOf('{/* Marketing with Consent */}'));
  assert.match(s5, /'Funnel steps: the order of events within one visit \(for example product page, cart, checkout\), so the site can see how many visits reach each step\. Reports count visits, not people\.'/);
});

test('DPA: funnel sentence in visitor analytics, version bumped past 1.7 with a changelog', () => {
  const dpa = read('DPA.md');
  const version = /\*\*Version:\*\* (1\.(\d+)), dated (\d{1,2} \w+ 20\d\d)\./.exec(dpa);
  assert.ok(version, 'version line');
  assert.ok(Number(version[2]) >= 8, 'version after 1.7');
  assert.match(dpa, new RegExp(`\\*Version: ${version[1].replace('.', '\\.')}, dated ${version[3]} \\(replaces version 1\\.\\d+`));
  assert.match(dpa, new RegExp(`\\*Changes in ${version[1].replace('.', '\\.')}: [^*]*sequence of events within one visit`));
  const row = dpa.split('\n').find((l) => l.startsWith('| **Categories of data — visitor analytics**'));
  assert.match(row, /the sequence of events within one visit \(event name, page path without query string and up to 1 kB of event properties the Customer sends, with values that look like email addresses or identifiers masked\), used for funnel reports/);
});

test('GDPR.md template lists funnel steps', () => {
  assert.match(read('GDPR.md'), /- \*\*Funnel steps\*\* — the order of page views, clicks, conversions, form and e-commerce events within one visit, so you can see how many visits reach each step of a funnel you set up\. Reports count visits, not people\./);
});

test('no funnel text claims completeness', () => {
  const texts = [read('src/lib/funnelSteps.ts'), read('src/components/dashboard/tabs/FunnelsTab.tsx'),
    read('docs/runbooks/funnel-engine.md')];
  for (const t of texts) assert.doesNotMatch(t, /all visitors|every visitor|100 ?%|\bcomplete picture\b/i);
});
