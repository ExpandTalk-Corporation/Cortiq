// tests/foundation/funnel-legal-texts.test.mjs
// Funnel engine spec §4: Privacy 6.4 and the DPA name the step order within a visit; the customer template matches;
// no copy claims completeness.
// Texts as changed by the jurist review in docs/legal/2026-12-funnel-engine-review.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('Privacy 6.4 names funnel steps per visit', () => {
  const privacy = read('src/content/privacy.ts');
  const s5 = privacy.slice(privacy.indexOf("id: 'visitor-analytics'"), privacy.indexOf('In-browser bot checks'));
  assert.match(s5, /'Funnel steps: the order of events within one visit \(for example product page, cart, checkout\), so the site can see how many visits reach each step\. Stored: event name, time, page address without query string and limited event details the site sends \(for example product or plan\); values that look like email addresses or identifiers are masked\. Reports count visits, not people\.'/);
  const sv = read('src/content/privacy-sv.ts');
  assert.match(sv, /'Trattsteg: [^']*Värden som ser ut som e-postadresser eller id-nummer maskeras\. Rapporterna räknar besök, inte personer\.'/);
  assert.match(privacy, /form analytics, funnel steps, conversion/);
  assert.match(sv, /formuläranalys, trattsteg, kon/);
});

test('DPA: funnel sentence in visitor analytics, version bumped past 1.8 with a changelog', () => {
  const dpa = read('DPA.md');
  const version = /\*\*Version:\*\* (1\.(\d+)), dated (\d{1,2} \w+ 20\d\d)\./.exec(dpa);
  assert.ok(version, 'version line');
  assert.ok(Number(version[2]) >= 9, 'version after 1.8');
  assert.match(dpa, new RegExp(`\\*Version: ${version[1].replace('.', '\\.')}, dated ${version[3]} \\(replaces version 1\\.\\d+`));
  assert.match(dpa, new RegExp(`\\*Changes in ${version[1].replace('.', '\\.')}: `));
  assert.match(dpa, /\*Changes in 1\.9: [^*]*sequence of events within one visit/);
  const row = dpa.split('\n').find((l) => l.startsWith('| **Categories of data — visitor analytics**'));
  assert.match(row, /the sequence of events within one visit \(event name, time, page path without query string and up to 1 kB of flat event properties the Customer sends; values that look like email addresses, identifiers or tokens are masked, product and form identifiers only when they look like an email address; click IDs, email addresses, phone numbers and transaction, order, user or visitor IDs are never stored\), used for funnel reports/);
  assert.match(dpa, /visits a site keeps in memory only are stored but left out of funnel reports/);
  assert.doesNotMatch(dpa, /no new category of personal data is collected/);
});

test('GDPR.md template lists funnel steps', () => {
  assert.match(read('GDPR.md'), /- \*\*Funnel steps\*\* — the order of page views, clicks, conversions, form and e-commerce events within one visit, stored for every consented visit \([^)]*masked\), so you can see how many visits reach each step of a funnel you set up\. Visits measured in memory only are stored but left out of funnel reports\. Rows follow the site's retention and are deleted with a visitor erasure\. Reports count visits, not people\./);
});

test('no funnel text claims completeness', () => {
  const texts = [read('src/lib/funnelSteps.ts'), read('src/components/dashboard/tabs/FunnelsTab.tsx'),
    read('docs/runbooks/funnel-engine.md')];
  for (const t of texts) assert.doesNotMatch(t, /all visitors|every visitor|100 ?%|\bcomplete picture\b/i);
});

test('the jurist review is on file and names the texts it covered', () => {
  const path = 'docs/legal/2026-12-funnel-engine-review.md';
  assert.ok(existsSync(join(root, path)), path);
  const review = read(path);
  for (const name of ['Privacy', 'DPA', 'GDPR.md']) assert.match(review, new RegExp(name));
});
