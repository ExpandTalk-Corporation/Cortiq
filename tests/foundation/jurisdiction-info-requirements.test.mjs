import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INFORMATION_REQUIREMENTS, validateCatalogue, selectRequirements, requiredConcepts } from '../../supabase/functions/_shared/jurisdiction/information-requirements.ts';

const BANNED = [/no consent needed/i, /\bcompliant\b/i, /no banner needed/i];
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.entry.id, r]));

test('AC23: catalogue validates (unique ids, markets, statuses, concept syntax, sources, uncertainties)', () => {
  assert.deepEqual(validateCatalogue(INFORMATION_REQUIREMENTS), []);
  for (const re of BANNED) assert.doesNotMatch(JSON.stringify(INFORMATION_REQUIREMENTS), re);
});

test('validateCatalogue catches each defect', () => {
  const e = INFORMATION_REQUIREMENTS[0];
  assert.match(validateCatalogue([e, e]).join(), /duplicate id/);
  assert.match(validateCatalogue([{ ...e, markets: ['mars'] }]).join(), /market/);
  assert.match(validateCatalogue([{ ...e, status: 'approved' }]).join(), /status/);
  assert.match(validateCatalogue([{ ...e, concepts: ['Purpose'] }]).join(), /concept/);
  assert.match(validateCatalogue([{ ...e, sources: [] }]).join(), /source/);
  assert.match(validateCatalogue([{ ...e, uncertainties: [] }]).join(), /uncertaint/);
});

test('MVP fill: GDPR art. 13(1)-(2) and 14(1)-(2) for eu, same elements for uk; drafts for ch, us_ca, ca_qc, br', () => {
  const ids = new Set(INFORMATION_REQUIREMENTS.map((e) => e.id));
  for (const a of ['13.1.a', '13.1.b', '13.1.c', '13.1.d', '13.1.e', '13.1.f', '13.2.a', '13.2.b', '13.2.c', '13.2.d', '13.2.e', '13.2.f',
    '14.1.a', '14.1.b', '14.1.c', '14.1.d', '14.1.e', '14.1.f', '14.2.a', '14.2.b', '14.2.c', '14.2.d', '14.2.e', '14.2.f', '14.2.g']) {
    assert.ok(ids.has(`eu.gdpr.${a}`), `eu ${a}`);
    assert.ok(ids.has(`uk.ukgdpr.${a}`), `uk ${a}`);
  }
  for (const m of ['ch', 'us_ca', 'ca_qc', 'br']) assert.ok(INFORMATION_REQUIREMENTS.some((e) => e.markets.includes(m)), m);
  assert.equal(INFORMATION_REQUIREMENTS.find((e) => e.id === 'eu.gdpr.13.1.c').element, 'purposes_and_legal_basis');
  assert.deepEqual(INFORMATION_REQUIREMENTS.find((e) => e.id === 'eu.gdpr.13.1.c').concepts, ['purpose.*', 'legal_basis.*']);
});

test('AC23: art. 14 entries only when the site declares data not from the visitor; market selection', () => {
  const base = { markets: ['eu'], notFromSubject: false, conditions: {} };
  const only13 = selectRequirements(base);
  assert.ok(only13.length > 0 && only13.every((r) => r.entry.markets.includes('eu') && r.entry.appliesWhen === 'collected_from_subject'));
  const with14 = selectRequirements({ ...base, notFromSubject: true });
  assert.ok(with14.some((r) => r.entry.id === 'eu.gdpr.14.2.f'));
  assert.ok(!selectRequirements({ ...base, markets: ['us_other'] }).length);
  assert.ok(selectRequirements({ ...base, markets: ['uk'] }).every((r) => r.entry.id.startsWith('uk.')));
});

test('conditions: true → applies with fact, false → not_applicable with fact, unknown → not_verified (never not_applicable without a fact)', () => {
  const rows = byId(selectRequirements({ markets: ['eu'], notFromSubject: false,
    conditions: { has_dpo: { value: false, fact: 'fact:dpo-none' }, legitimate_interest: { value: true, fact: 'fact:li' } } }));
  assert.deepEqual([rows['eu.gdpr.13.1.b'].state, rows['eu.gdpr.13.1.b'].citedFact], ['not_applicable', 'fact:dpo-none']);
  assert.deepEqual([rows['eu.gdpr.13.1.d'].state, rows['eu.gdpr.13.1.d'].citedFact], ['applies', 'fact:li']);
  assert.deepEqual([rows['eu.gdpr.13.1.f'].state, rows['eu.gdpr.13.1.f'].citedFact], ['not_verified', null]);
  assert.deepEqual([rows['eu.gdpr.13.1.c'].state, rows['eu.gdpr.13.1.c'].citedFact], ['applies', null]);
  for (const r of Object.values(rows)) if (r.state === 'not_applicable') assert.ok(r.citedFact);
});

test('law-scoped entries: CCPA answered no → not_applicable citing the profile answer', () => {
  const rows = selectRequirements({ markets: ['us_ca'], notFromSubject: false, appliesLaws: { us_ccpa: 'no' }, conditions: {} });
  assert.ok(rows.length && rows.every((r) => r.state === 'not_applicable' && r.citedFact === 'profile:us_ccpa=no'));
  const unknown = selectRequirements({ markets: ['us_ca'], notFromSubject: false, conditions: {} });
  assert.ok(unknown.every((r) => r.state === 'applies'));
});

test('AC23: every element below approved_internal shows "draft requirement list"; no policy text is generated', () => {
  for (const r of selectRequirements({ markets: ['eu', 'uk', 'ch', 'us_ca', 'ca_qc', 'br'], notFromSubject: true, conditions: {} })) {
    assert.equal(r.label, 'draft requirement list', r.entry.id);
    assert.ok(!('text' in r.entry), 'catalogue holds requirements, not policy text');
  }
});

test('requiredConcepts: sorted, unique, the hand-off list for policy-terms.ts (PR 2)', () => {
  const c = requiredConcepts();
  assert.deepEqual(c, [...new Set(c)].sort());
  for (const x of ['purpose.*', 'legal_basis.*', 'controller.identity', 'right.complaint', 'source.*']) assert.ok(c.includes(x), x);
});

test('UK GDPR: DUAA 2025 complaint-to-controller points 13(2)(ca) / 14(2)(da) are uk only', () => {
  const ids = new Set(INFORMATION_REQUIREMENTS.map((e) => e.id));
  assert.ok(ids.has('uk.ukgdpr.13.2.ca') && ids.has('uk.ukgdpr.14.2.da'));
  assert.ok(!ids.has('eu.gdpr.13.2.ca') && !ids.has('eu.gdpr.14.2.da'));
  assert.ok(requiredConcepts().includes('right.complaint_controller'));
});
