// tests/foundation/site-time.test.mjs
// Site-local report days (_shared/site-time.ts), incl. Europe/Stockholm DST change days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidTimeZone, normalizeTimeZone, dayInZone, todayInZone, addDays, zonedMidnightUtc,
  rangeBoundsInZone, dayLengthHours, zoneOffsetMs, siteTimeZone, clearSiteTimeZoneCache,
} from '../../supabase/functions/_shared/site-time.ts';

const STO = 'Europe/Stockholm';

test('validates full IANA names only', () => {
  for (const tz of ['UTC', STO, 'America/New_York', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata']) {
    assert.equal(isValidTimeZone(tz), true, tz);
  }
  for (const tz of ['', 'CET', 'UTC+3', 'GMT+1', 'Europe/Nowhere', 'posix/Europe/Stockholm', null, 42, 'x'.repeat(80)]) {
    assert.equal(isValidTimeZone(tz), false, String(tz));
  }
  assert.equal(normalizeTimeZone('Europe/Nowhere'), 'UTC');
  assert.equal(normalizeTimeZone(STO), STO);
});

test('local day of an instant', () => {
  // 23:30 UTC on 1 Dec is 00:30 on 2 Dec in Stockholm (CET, +1).
  assert.equal(dayInZone('2026-12-01T23:30:00Z', STO), '2026-12-02');
  assert.equal(dayInZone('2026-12-01T23:30:00Z', 'UTC'), '2026-12-01');
  assert.equal(dayInZone('2026-12-02T04:00:00Z', 'America/New_York'), '2026-12-01');
  assert.equal(todayInZone(STO, new Date('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.equal(dayInZone('2026-12-01T23:30:00Z', 'Not/AZone'), '2026-12-01', 'invalid zone falls back to UTC');
});

test('offsets around Stockholm DST (last Sunday of March and October 2026)', () => {
  assert.equal(zoneOffsetMs(Date.parse('2026-03-29T00:59:59Z'), STO), 3_600_000);
  assert.equal(zoneOffsetMs(Date.parse('2026-03-29T01:00:00Z'), STO), 7_200_000);
  assert.equal(zoneOffsetMs(Date.parse('2026-10-25T00:59:59Z'), STO), 7_200_000);
  assert.equal(zoneOffsetMs(Date.parse('2026-10-25T01:00:00Z'), STO), 3_600_000);
});

test('local midnight in UTC, incl. DST change days', () => {
  assert.equal(zonedMidnightUtc('2026-03-29', STO).toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(zonedMidnightUtc('2026-03-30', STO).toISOString(), '2026-03-29T22:00:00.000Z');
  assert.equal(zonedMidnightUtc('2026-10-25', STO).toISOString(), '2026-10-24T22:00:00.000Z');
  assert.equal(zonedMidnightUtc('2026-10-26', STO).toISOString(), '2026-10-25T23:00:00.000Z');
  assert.equal(zonedMidnightUtc('2026-06-15', 'UTC').toISOString(), '2026-06-15T00:00:00.000Z');
  // Santiago springs forward at local midnight: the day starts at 01:00 local (= 04:00 UTC).
  assert.equal(zonedMidnightUtc('2026-09-06', 'America/Santiago').toISOString(), '2026-09-06T04:00:00.000Z');
  assert.throws(() => zonedMidnightUtc('2026-3-1', STO), RangeError);
});

test('DST change days are 23 and 25 hours long', () => {
  assert.equal(dayLengthHours('2026-03-29', STO), 23);
  assert.equal(dayLengthHours('2026-10-25', STO), 25);
  assert.equal(dayLengthHours('2026-06-15', STO), 24);
  assert.equal(dayLengthHours('2026-03-29', 'UTC'), 24);
});

test('inclusive day range becomes [local midnight, next local midnight)', () => {
  assert.deepEqual(rangeBoundsInZone('2026-10-24', '2026-10-25', STO), {
    start: '2026-10-23T22:00:00.000Z', end: '2026-10-25T23:00:00.000Z',
  });
  assert.deepEqual(rangeBoundsInZone('2026-12-31', '2026-12-31', 'UTC'), {
    start: '2026-12-31T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z',
  });
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('siteTimeZone reads sites.timezone, caches 60 s and falls back to UTC', async () => {
  clearSiteTimeZoneCache();
  let reads = 0;
  const client = (tz, error = null) => ({
    from: (t) => {
      assert.equal(t, 'sites');
      return { select: () => ({ eq: () => ({ maybeSingle: async () => { reads++; return { data: tz === undefined ? null : { timezone: tz }, error }; } }) }) };
    },
  });
  assert.equal(await siteTimeZone(client(STO), 's1', 1000), STO);
  assert.equal(await siteTimeZone(client('UTC'), 's1', 50_000), STO, 'cached');
  assert.equal(reads, 1);
  assert.equal(await siteTimeZone(client('UTC'), 's1', 70_000), 'UTC', 'cache expired');
  assert.equal(await siteTimeZone(client('Bad/Zone'), 's2'), 'UTC');
  assert.equal(await siteTimeZone(client(undefined), 's3'), 'UTC');
  assert.equal(await siteTimeZone(client(STO, { message: 'boom' }), 's4'), 'UTC');
  assert.equal(await siteTimeZone({ from() { throw new Error('down'); } }, 's5'), 'UTC');
});

test('browser helpers: zone options and the insert fallback to UTC', async () => {
  const { timeZoneOptions, withBrowserTimeZone, browserTimeZone } = await import('../../src/lib/siteTime.ts');
  const opts = timeZoneOptions('Europe/Stockholm');
  assert.equal(opts[0], 'UTC');
  assert.ok(opts.includes('Europe/Stockholm'));
  assert.ok(opts.every(isValidTimeZone));
  assert.equal(new Set(opts).size, opts.length);
  const seen = [];
  const r = await withBrowserTimeZone(async (tz) => { seen.push(tz); return { error: tz === 'UTC' ? null : { code: '22023' } }; });
  assert.equal(r.error, null);
  assert.deepEqual(seen, browserTimeZone() === 'UTC' ? ['UTC'] : [browserTimeZone(), 'UTC']);
  // Other errors are returned as they are, without a retry.
  const calls = [];
  const other = await withBrowserTimeZone(async (tz) => { calls.push(tz); return { error: { code: '42501' } }; });
  assert.equal(other.error.code, '42501');
  assert.equal(calls.length, 1);
});

test('tool windows: bare dates are local midnights, defaults cover the last 7 local days', async () => {
  const { windowInZone } = await import('../../supabase/functions/_shared/site-time.ts');
  const now = new Date('2026-10-25T23:30:00Z'); // 00:30 on 26 Oct in Stockholm
  assert.deepEqual(windowInZone(undefined, undefined, STO, now), {
    since: '2026-10-18T22:00:00.000Z', until: '2026-10-26T23:00:00.000Z',
  });
  assert.deepEqual(windowInZone('2026-10-25', '2026-10-26', STO, now), {
    since: '2026-10-24T22:00:00.000Z', until: '2026-10-25T23:00:00.000Z',
  });
  assert.equal(windowInZone('2026-10-25T12:00:00Z', null, 'UTC', now).since, '2026-10-25T12:00:00Z', 'timestamps kept');
  assert.equal(windowInZone(undefined, undefined, 'UTC', now).until, '2026-10-26T00:00:00.000Z');
});
