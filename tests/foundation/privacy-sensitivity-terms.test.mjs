// Spec 2026-12-12 §3: literal sv + en art. 9 terms; strong = suggestion, weak or other language = check manually.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ART9_CATEGORIES, SENSITIVITY_TERMS, findSensitiveTerms, pageSensitivity,
} from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import { normalise } from '../../supabase/functions/_shared/privacy-intel/policy-terms.ts';

test('every art. 9 category has a strong sv and a strong en term', () => {
  for (const cat of ART9_CATEGORIES) {
    const entries = SENSITIVITY_TERMS.filter((t) => t.category === cat);
    const strong = (lang) => entries.flatMap((e) => e[lang].filter((x) => !e.weak?.includes(x)));
    assert.ok(strong('sv').length > 0, `${cat}: sv`);
    assert.ok(strong('en').length > 0, `${cat}: en`);
  }
});

test('terms are already normalised and weak terms belong to their entry', () => {
  for (const e of SENSITIVITY_TERMS) {
    for (const t of [...e.en, ...e.sv]) assert.equal(t, normalise(t), t);
    for (const w of e.weak ?? []) assert.ok(e.en.includes(w) || e.sv.includes(w), w);
  }
});

test('no party or religious community names (preset covers those sites)', () => {
  const all = SENSITIVITY_TERMS.flatMap((e) => [...e.en, ...e.sv]);
  for (const name of ['socialdemokraterna', 'moderaterna', 'sverigedemokraterna', 'svenska kyrkan', 'pingstkyrkan', 'labour party']) {
    assert.ok(!all.includes(name), name);
  }
});

test('whole-word matching: ivf does not match motivfoto', () => {
  assert.deepEqual(findSensitiveTerms('Motivfoto och porträtt', 'title'), []);
  assert.equal(findSensitiveTerms('IVF-behandling', 'title')[0].term, 'ivf');
});

test('clinic path is suggested health on the path', () => {
  const s = pageSensitivity({ path: '/fertilitet/ivf/' }, null);
  assert.equal(s.level, 'suggested');
  assert.equal(s.category, 'health');
  assert.equal(s.source, 'term');
  assert.equal(s.where, 'path');
  assert.ok(['fertilitet', 'ivf'].includes(s.term));
  assert.equal(s.checkManually, false);
});

test('title and h1 are matched too', () => {
  assert.equal(pageSensitivity({ path: '/om-oss/', title: 'Om vår församling' }, null).category, 'religious_beliefs');
  assert.equal(pageSensitivity({ path: '/x/', h1: 'Join your trade union' }, null).category, 'trade_union');
});

test('weak hit only is check manually, never a suggestion', () => {
  const s = pageSensitivity({ path: '/blogg/', title: 'Hälsa och välmående' }, null);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true);
  assert.equal(s.hits[0].weak, true);
});

test('a page in another language is check manually even with a strong literal hit', () => {
  const s = pageSensitivity({ path: '/klinik/', title: 'IVF Klinik', lang: 'de' }, null);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true);
  assert.equal(pageSensitivity({ path: '/ivf/', lang: 'sv-SE' }, null).level, 'suggested');
  assert.equal(pageSensitivity({ path: '/ivf/', lang: 'en' }, null).level, 'suggested');
});

test('industry preset confirms every page', () => {
  const s = pageSensitivity({ path: '/kontakt/' }, 'religious_beliefs');
  assert.deepEqual([s.level, s.category, s.source, s.checkManually], ['confirmed', 'religious_beliefs', 'preset', false]);
});

test('ordinary shop page is not sensitive and needs no manual check', () => {
  const s = pageSensitivity({ path: '/sofror/', title: 'Sofror och fåtöljer', h1: 'Sofror' }, null);
  assert.deepEqual([s.level, s.checkManually, s.hits.length], ['none', false, 0]);
});

test('percent-encoded paths are decoded; malformed encoding does not throw', () => {
  assert.equal(pageSensitivity({ path: '/f%C3%B6rsamling/' }, null).category, 'religious_beliefs');
  assert.equal(pageSensitivity({ path: '/%E0%A4%A/' }, null).level, 'none');
  assert.equal(pageSensitivity({ path: '/vard_hiv+test/' }, null).category, 'health');
});
