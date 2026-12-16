// Spec 2026-12-12 §2.3: table-driven level function; uncertainty and consent never lower a sensitive transfer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assessRisk, OBSERVATION_CLASSES, RISK_RULES_VERSION, LEVEL_LABEL, levelText, CLASS_TEXT, CLASS_TITLE, RISK_HEADING, PUBLIC_CLASSES,
  RISK_DISCLAIMER,
} from '../../supabase/functions/_shared/privacy-intel/risk.ts';

const SENS = ['none', 'suggested', 'confirmed'];
const ROLES = ['own_purposes', 'processor', null];
const IDS = [true, false];
const STATES = ['none', 'reject', 'accept'];
const BASE = { preexisting_cookie: 1, unknown_identifier: 2, request_before_consent: 3, tracking_before_consent: 4 };

function* grid(classes) {
  for (const cls of classes) for (const sensitivity of SENS) for (const role of ROLES)
    for (const hasIdentifier of IDS) for (const consentState of STATES) yield { cls, sensitivity, role, hasIdentifier, consentState };
}

test('classes 1–4 take their base level whatever the context, always confirmed', () => {
  for (const input of grid(Object.keys(BASE))) {
    const a = assessRisk(input);
    assert.equal(a.level, BASE[input.cls], JSON.stringify(input));
    assert.equal(a.confirmed, true);
    assert.equal(a.ruleId, `risk.${input.cls}`);
    assert.equal(a.version, RISK_RULES_VERSION);
  }
});

test('sensitive_transfer table: own purposes or unknown 5, processor with id 4, without 3', () => {
  const expected = (role, id) => (role === 'processor' ? (id ? 4 : 3) : 5);
  for (const input of grid(['sensitive_transfer'])) {
    if (input.sensitivity === 'none') continue;
    const a = assessRisk(input);
    assert.equal(a.level, expected(input.role, input.hasIdentifier), JSON.stringify(input));
    assert.equal(a.confirmed, input.sensitivity === 'confirmed');
    assert.equal(a.version, RISK_RULES_VERSION);
  }
});

test('unknown role is never below own_purposes', () => {
  for (const input of grid(OBSERVATION_CLASSES)) {
    if (input.cls === 'sensitive_transfer' && input.sensitivity === 'none') continue;
    assert.ok(assessRisk({ ...input, role: null }).level >= assessRisk({ ...input, role: 'own_purposes' }).level);
  }
});

test('accept never lowers a sensitive transfer below reject or none', () => {
  for (const input of grid(['sensitive_transfer'])) {
    if (input.sensitivity === 'none') continue;
    const accept = assessRisk({ ...input, consentState: 'accept' }).level;
    assert.ok(accept >= assessRisk({ ...input, consentState: 'reject' }).level);
    assert.ok(accept >= assessRisk({ ...input, consentState: 'none' }).level);
  }
});

test('a sensitive transfer needs a suggested or confirmed page', () => {
  assert.throws(() => assessRisk({ cls: 'sensitive_transfer', sensitivity: 'none', role: null, hasIdentifier: true, consentState: 'none' }), RangeError);
});

test('level names and the unconfirmed wording', () => {
  assert.deepEqual(LEVEL_LABEL, {
    1: 'Information point', 2: 'Needs investigation', 3: 'Needs purpose analysis', 4: 'High – check first', 5: 'Very high – check first',
  });
  const a = assessRisk({ cls: 'sensitive_transfer', sensitivity: 'suggested', role: null, hasIdentifier: true, consentState: 'accept' });
  assert.equal(levelText(a), 'Very high – check first (unconfirmed — review)');
  assert.equal(levelText({ ...a, confirmed: true }), 'Very high – check first');
  assert.equal(RISK_HEADING, "CortIQ's technical risk assessment");
});

test('copy never states a legal conclusion (spec copy rule)', () => {
  const FORBIDDEN = [/unlawful/i, /illegal/i, /violat/i, /breach/i, /compliant/i, /compliance score/i,
    /processes special.category/i, /olaglig/i, /bryter mot/i, /\bgdpr\b/i];
  const texts = [...Object.values(LEVEL_LABEL), ...Object.values(CLASS_TEXT), RISK_HEADING, RISK_DISCLAIMER,
    levelText({ level: 5, confirmed: false, ruleId: 'x', version: 'x' })];
  for (const t of texts) for (const re of FORBIDDEN) assert.doesNotMatch(t, re, t);
  for (const cls of OBSERVATION_CLASSES) assert.ok(CLASS_TEXT[cls].length > 0, cls);
});

test('I-2: before-consent copy is true in both the no-choice and refused states (BEFORE_CONSENT = none, reject)', () => {
  for (const cls of ['request_before_consent', 'tracking_before_consent']) {
    const text = CLASS_TEXT[cls];
    assert.doesNotMatch(text, /before the visitor made a choice/i, cls);
    assert.match(text, /refus|reject/i, cls);
  }
});

test('public classes are levels 1–4 only', () => {
  assert.deepEqual([...PUBLIC_CLASSES].sort(), Object.keys(BASE).sort());
});

test('every class has a title and a text; before-consent texts cover a category not accepted (M-2)', () => {
  for (const c of OBSERVATION_CLASSES) {
    assert.ok(CLASS_TITLE[c] && CLASS_TEXT[c], c);
  }
  assert.match(CLASS_TEXT.request_before_consent, /category the test did not accept/);
  assert.match(CLASS_TEXT.tracking_before_consent, /category the test did not accept/);
});

test('jurist-agent review (2026-12-13): consent-class titles and the risk footer use the reviewed wording', () => {
  assert.match(CLASS_TITLE.request_before_consent, /no matching consent in the test/);
  assert.match(CLASS_TITLE.tracking_before_consent, /no matching consent in the test/);
  assert.match(RISK_DISCLAIMER, /does not say whether the site complies/);
  assert.doesNotMatch(RISK_DISCLAIMER, /non-compliant|compliance score/i);
  const riskSectionView = readFileSync(
    fileURLToPath(new URL('../../src/components/tracking-check/RiskSectionView.tsx', import.meta.url)), 'utf8',
  );
  assert.doesNotMatch(riskSectionView, /destructive/);
});
