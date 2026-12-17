// The /dpa/ page is generated from DPA.md (scripts/gen-dpa-page.mjs); the legal master stays one file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE_FILE, renderPage } from '../../scripts/gen-dpa-page.mjs';
import { DPA } from '../../src/content/dpa.ts';

test('src/content/dpa.ts is generated from DPA.md', () => {
  assert.equal(readFileSync(PAGE_FILE, 'utf8').replace(/\r\n/g, '\n'), renderPage());
});

test('the page carries the DPA version, every numbered section and the change history', () => {
  const md = readFileSync(new URL('../../DPA.md', import.meta.url), 'utf8');
  const version = /\*\*Version:\*\*\s*(\S+),/.exec(md)[1];
  assert.match(DPA.lead, new RegExp(`^Version ${version.replace('.', '\.')},`));
  const numbered = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(DPA.sections.filter((s) => /^\d+\./.test(s.heading)).map((s) => s.heading), numbered);
  const history = DPA.sections.find((s) => s.id === 'version-history');
  assert.ok(history.blocks.some((b) => b.text?.startsWith(`Changes in ${version}:`)));
  assert.ok(DPA.sections.some((s) => s.id === 'sub-processors'), 'privacy pages link /dpa/#sub-processors');
});
