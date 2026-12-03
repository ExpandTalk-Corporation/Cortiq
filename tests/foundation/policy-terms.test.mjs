// Spec 2026-12-02 §5.4 + AC22 (terms part) + AC23 (catalogue concepts exist in policy-terms.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POLICY_TERMS, normalise, findConcepts, conceptStatus, termResolves, detectLang, parseLifetimes } from '../../supabase/functions/_shared/privacy-intel/policy-terms.ts';
import { requiredConcepts } from '../../supabase/functions/_shared/jurisdiction/information-requirements.ts';

const DAY = 86400;

test('AC23 hand-off: every concept the information-requirements catalogue names resolves to a term', () => {
  for (const c of requiredConcepts()) assert.ok(termResolves(c), c);
  assert.equal(termResolves('right.nope'), false);
  assert.equal(termResolves('nope.*'), false);
});

test('terms are unique, well-formed and have at least one alias', () => {
  const ids = new Set();
  for (const t of POLICY_TERMS) {
    assert.ok(!ids.has(t.id), t.id); ids.add(t.id);
    assert.match(t.id, /^[a-z_]+\.[a-z0-9_]+$/);
    assert.ok(t.en.length + t.sv.length > 0, t.id);
    for (const w of t.weak ?? []) assert.ok([...t.en, ...t.sv].includes(w), `${t.id}: weak alias ${w} not an alias`);
  }
});

test('Swedish and English key terms', () => {
  const sv = 'Personuppgiftsansvarig är Exempel AB. Du kan kontakta vårt dataskyddsombud. Du har rätt att lämna klagomål till Integritetsskyddsmyndigheten.';
  const ids = findConcepts(sv, 'sv').map((h) => h.id);
  for (const id of ['controller.identity', 'dpo.contact', 'right.complaint']) assert.ok(ids.includes(id), id);
  const en = 'You may lodge a complaint with a supervisory authority, or complain to us first.';
  const enIds = findConcepts(en, 'en').map((h) => h.id);
  assert.ok(enIds.includes('right.complaint'));
  assert.ok(enIds.includes('right.complaint_controller'));
});

test('matching is literal on whole words after normalising', () => {
  assert.equal(normalise('  Data\u00A0Protection   OFFICER '), 'data protection officer');
  assert.equal(normalise('IP\u2011adress'), 'ip adress');
  assert.ok(findConcepts('Vi sparar din IP-adress.', 'sv').some((h) => h.id === 'data_category.ip_address'));
  assert.equal(findConcepts('profilingsverktyg', 'sv').some((h) => h.id === 'automated_decision.profiling'), false, 'no partial-word hits');
});

test('Review Focus 5: another language, or only a generic word, is check_manually — never mentioned', () => {
  assert.equal(conceptStatus('Wir verwenden Cookies und den Datenschutzbeauftragten.', 'other', 'dpo.contact'), 'check_manually');
  assert.equal(conceptStatus('Uppgifterna sparas.', 'sv', 'retention.*'), 'check_manually', '"sparas" alone is a weak hit');
  assert.equal(conceptStatus('Lagringstiden är 13 månader.', 'sv', 'retention.*'), 'mentioned');
  assert.equal(conceptStatus('Nothing relevant here.', 'en', 'dpo.contact'), 'not_mentioned');
  assert.equal(conceptStatus('Contact our data protection officer.', 'en', 'dpo.contact'), 'mentioned');
});

test('language: <html lang> first, otherwise term hits', () => {
  assert.equal(detectLang('sv-SE', 'anything'), 'sv');
  assert.equal(detectLang('en', 'anything'), 'en');
  assert.equal(detectLang('de-DE', 'personuppgifter'), 'other');
  assert.equal(detectLang(null, 'Vi behandlar personuppgifter med ditt samtycke och du har rätt till radering.'), 'sv');
  assert.equal(detectLang('', 'We process personal data with your consent and you have a right to erasure.'), 'en');
  assert.equal(detectLang(undefined, 'Lorem ipsum dolor sit amet.'), 'other');
});

test('lifetime patterns in both languages', () => {
  const s = (t) => parseLifetimes(t).map((l) => l.seconds);
  assert.deepEqual(s('_ga: 2 years. _gid: 24 hours. test_cookie: 15 minutes.'), [730 * DAY, DAY, 900]);
  assert.deepEqual(s('_ga sparas i 2 år, IDE i 13 månader och _fbc i 90 dagar.'), [730 * DAY, 390 * DAY, 90 * DAY]);
  assert.deepEqual(s('1 year, 1 month, 1 day, 1 hour'), [365 * DAY, 30 * DAY, DAY, 3600]);
  assert.deepEqual(s('Session cookie / sessionscookie, raderas när sessionen avslutas'), ['session', 'session']);
  assert.deepEqual(s('in 2 timmar, 5 minuter'), [7200, 300], 'a comma list stays separate');
  assert.deepEqual(s('version 2 of the yearbook'), []);
  assert.equal(parseLifetimes('expires after 2 years')[0].text, '2 years');
});

test('final review: common Swedish plural and definite forms, and soft hyphens, are found', () => {
  const st = (t, c) => conceptStatus(t, 'sv', c);
  assert.equal(st('Vi sparar IP-adresser.', 'data_category.ip_address'), 'mentioned');
  assert.equal(st('Uppgifter kan föras över till tredjeländer.', 'transfer.third_country'), 'mentioned');
  assert.equal(st('Vi använder kakorna nedan.', 'data_category.cookie'), 'mentioned');
  assert.equal(st('Vi lagrar uppgifter med ditt samtycket.', 'legal_basis.consent'), 'mentioned');
  assert.equal(st('Personuppgifts­ansvarig är Exempel AB.', 'controller.identity'), 'mentioned');
  assert.equal(normalise('personuppgifts­ansvarig'), 'personuppgiftsansvarig');
  assert.notEqual(st('ändamålen med behandlingen', 'purpose.processing'), 'not_mentioned');
});

test('minor 5: compound, written-out and abbreviated lifetimes', () => {
  const s = (t) => parseLifetimes(t).map((l) => l.seconds);
  assert.deepEqual(s('_ga expires after 1 year and 1 month.'), [395 * DAY]);
  assert.equal(parseLifetimes('expires after 1 year and 1 month')[0].text, '1 year and 1 month');
  assert.deepEqual(s('in 2 timmar och 5 minuter'), [7500]);
  assert.deepEqual(s('1 år, 2 månader och 3 dagar'), [365 * DAY, 63 * DAY], 'comma separates, och joins a smaller unit');
  assert.deepEqual(s('1 day and 1 year'), [DAY, 365 * DAY], 'a larger unit after "and" is a new value');
  assert.deepEqual(s('_ga sparas i två år och _gid i ett dygn.'), [730 * DAY, DAY]);
  assert.deepEqual(s('expires after two years; IDE after thirteen months'), [730 * DAY, 390 * DAY]);
  assert.deepEqual(s('IDE: 13 mån. _fbp: 3 mån'), [390 * DAY, 90 * DAY]);
  assert.deepEqual(s('lagras i 13 mnd, 30 min, 2 tim'), [390 * DAY, 1800, 7200]);
  assert.deepEqual(s('2 yrs, 6 mos, 12 hrs'), [730 * DAY, 180 * DAY, 12 * 3600]);
  assert.deepEqual(s('min sida, minimum, the twelve apostles, ett århundrade'), []);
});
