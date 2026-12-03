import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrecondition, assessRoom, roomLabel, STALE_AFTER_DAYS } from '../../supabase/functions/_shared/jurisdiction/preconditions.ts';
import { PACK } from '../../supabase/functions/_shared/jurisdiction/packs.ts';
import { VENDOR_TERMS_PACK } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';

const NOW = new Date('2026-12-03T12:00:00Z');
const FRESH = '2026-12-01T00:00:00Z';
const rule = (over) => ({
  id: 'us_ca.statistics.notice', version: 1, markets: ['us_ca'], purposes: ['statistics'], technique: { storage: 'persistent', identifiers: 'session' },
  outcome: 'allowed_unless_opt_out', status: 'approved_internal', law: 'us_ccpa', relaxable: false, requiredLegalBasis: null,
  sources: [{ title: 't', ref: 'r', checked: '2026-12-03' }], uncertainties: ['u'], assessment: 'Hypothesis: test.', effectiveFrom: '2026-01-01',
  approval: { approvedBy: 'x', approvedAt: '2026-12-01', reviewDue: '2027-02-01' },
  preconditions: ['profile:us_ccpa=yes', 'assessment:lia', 'notice:right.opt_out', 'opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient'],
  ...over,
});
const lia = (over) => ({ kind: 'lia', author: 'customer_counsel', purposes: ['statistics'], methods: 'all', markets: ['us_ca'], validUntil: '2027-06-01', documentRef: 'LIA-1', ...over });
const facts = (over) => ({
  profile: { us_ccpa: 'yes' }, assessments: [lia({})],
  notices: { 'right.opt_out': { mentioned: true, documentComplete: true, observedAt: FRESH } },
  optOutChannel: { statistics: { state: 'met', observedAt: FRESH } }, gpcHonoured: { statistics: { state: 'met', observedAt: FRESH } },
  vendorTermsStricter: false, coverage: { us_ca: 'sufficient' }, ...over,
});
const room = (over = {}, f = {}) => assessRoom({ rule: rule(over.rule ?? {}), market: 'us_ca', purpose: 'statistics',
  technique: { storage: 'persistent', identifiers: 'session' }, facts: facts(f), now: NOW, ...over.input });
const why = (r) => r.missing.map((m) => `${m.precondition}:${m.why}`);

test('catalogue parser: the seven forms, nothing else', () => {
  assert.deepEqual(parsePrecondition('profile:us_ccpa=no'), { kind: 'profile', law: 'us_ccpa', answer: 'no' });
  assert.deepEqual(parsePrecondition('assessment:dpia'), { kind: 'assessment', assessment: 'dpia' });
  assert.deepEqual(parsePrecondition('notice:recipient.google'), { kind: 'notice', concept: 'recipient.google' });
  for (const k of ['opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient']) assert.deepEqual(parsePrecondition(k), { kind: k });
  for (const bad of ['assessment:ai_review', 'profile:us_ccpa=maybe', 'notice:', 'notice:purpose.*', 'opt_out', '']) assert.equal(parsePrecondition(bad), null, bad);
});

test('every precondition in the packs parses', () => {
  for (const r of [...PACK.rules, ...VENDOR_TERMS_PACK.rules]) for (const p of r.preconditions ?? []) assert.ok(parsePrecondition(p), `${r.id}: ${p}`);
});

test('AC24: all preconditions met by fresh facts on an approved rule → opportunity', () => {
  const r = room();
  assert.equal(r.status, 'opportunity');
  assert.match(roomLabel(r), /^Opportunity/);
});

test('AC24: one unmet precondition → possible room with what is missing', () => {
  const r = room({}, { optOutChannel: { statistics: { state: 'unmet', observedAt: FRESH } } });
  assert.equal(r.status, 'possible_room');
  assert.deepEqual(why(r), ['opt_out_channel:unmet']);
  assert.equal(roomLabel(r), 'Possible room — missing: opt_out_channel (unmet)');
});

test('AC24: ai_agent assessment never meets assessment:*', () => {
  const r = room({}, { assessments: [lia({ author: 'ai_agent' })] });
  assert.deepEqual(why(r), ['assessment:lia:unmet']);
});

test('Review focus 4: expired, other market, other method or wrong kind never meets assessment:*', () => {
  assert.deepEqual(why(room({}, { assessments: [lia({ validUntil: '2026-12-01' })] })), ['assessment:lia:stale']);
  assert.deepEqual(why(room({}, { assessments: [lia({ markets: ['eu'] })] })), ['assessment:lia:unmet']);
  assert.deepEqual(why(room({}, { assessments: [lia({ kind: 'dpia' })] })), ['assessment:lia:unmet']);
  const scoped = lia({ methods: ['cookie_or_storage'] });
  assert.deepEqual(why(room({ input: { method: 'ip_address' } }, { assessments: [scoped] })), ['assessment:lia:unmet']);
  assert.deepEqual(why(room({}, { assessments: [scoped] })), ['assessment:lia:unmet'], 'unknown method needs an all-methods assessment');
  assert.equal(room({ input: { method: 'cookie_or_storage' } }, { assessments: [scoped] }).status, 'opportunity');
});

test('not_verified, stale, insufficient coverage and incomplete documents are kept apart', () => {
  const old = new Date(NOW.getTime() - (STALE_AFTER_DAYS + 1) * 86400e3).toISOString();
  const r = room({}, {
    profile: { us_ccpa: 'dont_know' }, notices: { 'right.opt_out': { mentioned: true, documentComplete: false, observedAt: FRESH } },
    optOutChannel: {}, gpcHonoured: { statistics: { state: 'met', observedAt: old } }, vendorTermsStricter: null, coverage: { us_ca: 'partial' },
  });
  assert.deepEqual(why(r), ['profile:us_ccpa=yes:not_verified', 'notice:right.opt_out:not_verified', 'opt_out_channel:not_verified',
    'gpc_honoured:stale', 'vendor_terms_allow:not_verified', 'coverage_sufficient:insufficient_coverage']);
  assert.deepEqual(why(room({}, { vendorTermsStricter: true, coverage: { us_ca: 'not_measured' } })),
    ['vendor_terms_allow:unmet', 'coverage_sufficient:not_verified']);
});

test('draft rule is never an opportunity; unknown precondition fails closed', () => {
  assert.deepEqual(why(room({ rule: { status: 'draft', approval: null } })), ['rule_approved:unmet']);
  assert.deepEqual(why(room({ rule: { preconditions: ['magic'] } })), ['magic:unknown_precondition']);
});

test('AC24: tighten and hard floor always win; a rule no looser than baseline is no room', () => {
  assert.deepEqual(room({ input: { tighten: 'off' } }), { status: 'no_room', reason: 'tighten' });
  assert.deepEqual(room({ input: { tighten: 'opt_in' } }), { status: 'no_room', reason: 'tighten' });
  const eu = assessRoom({ rule: rule({ markets: ['eu'] }), market: 'eu', purpose: 'statistics', technique: { storage: 'persistent', identifiers: 'cross_site' }, facts: facts({}), now: NOW });
  assert.deepEqual(eu, { status: 'no_room', reason: 'floor.eu_cross_site' });
  assert.deepEqual(room({ rule: { outcome: 'needs_opt_in' } }), { status: 'no_room', reason: 'not_looser' });
});

test('sharing purposes carry the GPC floor as a standing constraint', () => {
  const r = assessRoom({ rule: rule({ purposes: ['attribution'] }), market: 'us_ca', purpose: 'attribution', technique: { storage: 'persistent', identifiers: 'session' },
    facts: facts({ optOutChannel: { attribution: { state: 'met', observedAt: FRESH } }, gpcHonoured: { attribution: { state: 'met', observedAt: FRESH } },
      assessments: [lia({ purposes: ['attribution'] })] }), now: NOW });
  assert.equal(r.status, 'opportunity');
  assert.deepEqual(r.floors, ['floor.gpc_sharing']);
});

test('Final review 3: a rule that does not cover the case is never room; unknown method is not_verified', () => {
  assert.deepEqual(room({ input: { market: 'eu' } }), { status: 'no_room', reason: 'not_applicable' });
  assert.deepEqual(room({ input: { purpose: 'conversion' } }), { status: 'no_room', reason: 'not_applicable' });
  assert.deepEqual(room({ rule: { effectiveFrom: '2030-01-01' } }), { status: 'no_room', reason: 'not_applicable' });
  assert.deepEqual(room({}, { profile: { us_ccpa: 'no' } }), { status: 'no_room', reason: 'not_applicable' });
  assert.deepEqual(room({ input: { technique: { storage: 'persistent', identifiers: 'cross_site' } } }), { status: 'no_room', reason: 'not_applicable' });
  assert.deepEqual(room({ rule: { methods: ['ip_address'] }, input: { method: 'cookie_or_storage' } }), { status: 'no_room', reason: 'not_applicable' });
  assert.equal(room({ rule: { methods: ['ip_address'] }, input: { method: 'ip_address' } }).status, 'opportunity');
  const unknown = room({ rule: { methods: ['ip_address'] } });
  assert.equal(unknown.status, 'possible_room');
  assert.deepEqual(why(unknown), ['method:not_verified']);
});
