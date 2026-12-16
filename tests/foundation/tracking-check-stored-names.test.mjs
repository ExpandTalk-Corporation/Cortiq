import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collapseNames, storedNameKey } from '../../supabase/functions/_shared/tracking-check/stored-name.ts';
import { assess } from '../../supabase/functions/_shared/tracking-check/assess/index.ts';
import { vendorMatrix } from '../../supabase/functions/_shared/tracking-check/vendor-matrix.ts';
import { cellText, consentJourney } from '../../supabase/functions/_shared/tracking-check/report.ts';
import { page, site, st, POLICY } from './tracking-check-fixtures.mjs';

// Synthetic ids only.
const opt = (visitor, rnd, project) => `optimizely_data$$oeu${visitor}r${rnd}$$${project}$$variation_map`;
const OPT_KEY = 'optimizely_data$$oeu*r*$$*$$variation_map';

test('generated ids in a name collapse to *', () => {
  assert.equal(storedNameKey(opt('1111111111111', '0.1234567890123456', '2222222222222222')), OPT_KEY);
  assert.equal(storedNameKey('session_123e4567-e89b-12d3-a456-426614174000'), 'session_*');
  assert.equal(storedNameKey('cache_0123456789abcdef0123'), 'cache_*');
  assert.equal(storedNameKey('tool_1234567890123'), 'tool_*');
});

test('short ids, versions and plain names stay as they are', () => {
  for (const name of ['_ga_TEST123456', '_ga', 'hubspotutk', '__hs_cookie_cat_pref', 'lib_v1.2.3', 'id_12345', '_hjSession_1234567', 'deadbeefdeadbeefdead']) {
    assert.equal(storedNameKey(name), name);
  }
});

test('collapseNames lists each family once, in first-seen order, and is idempotent', () => {
  const names = [opt('1111111111111', '0.1111111111', '3333333333333333'), '_ga', opt('2222222222222', '0.2222222222', '4444444444444444')];
  assert.deepEqual(collapseNames(names), [OPT_KEY, '_ga']);
  assert.deepEqual(collapseNames(collapseNames(names)), [OPT_KEY, '_ga']);
});

test('the matrix, journey and findings list a generated-id family once', () => {
  const keys = Array.from({ length: 50 }, (_, i) => opt(String(1000000000000 + i), `0.${String(5000000000 + i)}`, '7777777777777777'));
  const target = site('target', [page('/', { states: [st('none', { storageKeys: keys }), st('reject'), st('accept', { storageKeys: keys })] })]);
  const findings = assess({ mode: 'policy', baseline: null, policy: POLICY, target });
  const rows = vendorMatrix(target, findings);
  const row = rows.find((r) => r.id === 'optimizely');
  assert.ok(row, 'optimizely row');
  assert.deepEqual(row.states.none.stored, [OPT_KEY]);
  assert.equal(cellText(row.states.none), `Stores ${OPT_KEY}`);
  const before = findings.find((f) => f.checkKey === 'consent.before_choice.optimizely');
  if (before) assert.ok(!JSON.stringify(before).includes('oeu1000000000000'), 'finding lists the pattern, not each name');
  assert.deepEqual(consentJourney(rows, findings)[0].tools.find((t) => t.id === 'optimizely').stored, [OPT_KEY]);
});

test('rows stored before the collapse read the same way', () => {
  const cell = { pages: ['/'], of: 1, stored: [opt('1111111111111', '0.1111111111', '3333333333333333'), opt('2222222222222', '0.2222222222', '3333333333333333')] };
  assert.equal(cellText(cell), `Stores ${OPT_KEY}`);
});
