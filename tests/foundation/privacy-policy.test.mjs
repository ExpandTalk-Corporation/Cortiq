// The privacy policy exists in English (src/content/privacy.ts) and Swedish (privacy-sv.ts). Both must have the
// same sections in the same order with the same numbers, the same update date, and link to each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const en = readFileSync('src/content/privacy.ts', 'utf8');
const sv = readFileSync('src/content/privacy-sv.ts', 'utf8');
const ids = (s) => [...s.matchAll(/^ {6}id: '([^']+)'/gm)].map((m) => m[1]);
const numbers = (s) => [...s.matchAll(/^ {6}heading: '([\d.]+) /gm)].map((m) => m[1]);
const MONTHS_SV = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

test('English and Swedish policies have the same sections and numbers', () => {
  assert.ok(ids(en).length >= 18);
  assert.deepEqual(ids(sv), ids(en));
  assert.deepEqual(numbers(sv), numbers(en));
});

test('both versions carry the same update date', () => {
  const [, d1, m1, y1] = en.match(/PRIVACY_UPDATED = '(\d+) (\w+) (\d{4})'/);
  const [, d2, m2, y2] = sv.match(/PRIVACY_SV_UPDATED = '(\d+) (\w+) (\d{4})'/);
  assert.deepEqual([d2, MONTHS_SV.indexOf(m2), y2], [d1, MONTHS_EN.indexOf(m1), y1]);
});

test('the versions link to each other and the Swedish page is marked sv', () => {
  assert.match(en, /\[Läs på svenska\]\(\/privacy\/sv\/\)/);
  assert.match(sv, /\[Read in English\]\(\/privacy\/\)/);
  assert.match(sv, /lang: 'sv'/);
  assert.match(readFileSync('src/marketing-routes.ts', 'utf8'), /path: '\/privacy\/sv\/',[\s\S]{0,600}?lang: 'sv'/);
});

test('legal pages hide the product call to action', () => {
  assert.match(en, /cta: false/);
  assert.match(sv, /cta: false/);
});
