// Banner answers are counted in the database. Reading rows stopped at a limit, so the total froze there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAnalyticsAcceptance, fetchConsentStats } from '../../src/lib/consentAcceptance.ts';

// Answers a head count the way PostgREST does, from the filters the code asked for.
function client(rows, error = null) {
  return { from(table) {
    assert.equal(table, 'cookie_consents');
    let left = rows;
    const q = {
      select(_cols, opts) { assert.deepEqual(opts, { count: 'exact', head: true }); return q; },
      eq(k, v) { left = left.filter((r) => r[k] === v); return q; },
      gte(k, v) { left = left.filter((r) => r[k] >= v); return q; },
      contains(k, want) { left = left.filter((r) => Object.entries(want).every(([x, y]) => r[k]?.[x] === y)); return q; },
      then(resolve) { resolve({ count: error ? null : left.length, data: null, error }); },
    };
    return q;
  } };
}
const answer = (analytics, marketing, created_at = '2026-10-05T00:00:00Z') => ({ site_id: 's1', consent_types: { analytics, marketing }, created_at });

test('the total does not stop at 100 or 1,000 answers', async () => {
  const rows = [...Array.from({ length: 1500 }, () => answer(true, true)), ...Array.from({ length: 500 }, () => answer(false, false)),
    ...Array.from({ length: 400 }, () => answer(true, false)), { ...answer(true, true), site_id: 'other' }];
  assert.deepEqual(await fetchConsentStats(client(rows), 's1', new Date('2026-10-05T12:00:00Z')),
    { total: 2400, analytics: 1900, marketing: 1500, rejected: 500, last24h: 2400 });
});

test('acceptance: answers in the window that grant analytics, null without answers', async () => {
  const rows = [answer(true, false), answer(false, false), answer(true, true, '2026-09-01T00:00:00Z')];
  assert.equal(await fetchAnalyticsAcceptance(client(rows), 's1', '2026-10-01T00:00:00Z'), 0.5);
  assert.equal(await fetchAnalyticsAcceptance(client([]), 's1', '2026-10-01T00:00:00Z'), null);
});

test('a database error is thrown, never shown as zero', async () => {
  await assert.rejects(fetchConsentStats(client([], { message: 'timeout' }), 's1'), { message: 'timeout' });
});
