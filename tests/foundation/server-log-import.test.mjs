// Server log import: correct dates, distinct visitors, all or nothing, never the same file twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateLog, logPath, parseClfDate, splitCsv } from '../../supabase/functions/_shared/server-log.ts';
import { runSqlFixture } from './run-sql.mjs';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const day = (d) => d.toISOString().slice(0, 10);
const clf = (ip, at, req, status, ref = '-', ua = CHROME) => `${ip} - - [${at}] "${req} HTTP/1.1" ${status} 123 "${ref}" "${ua}"`;

test('PostgreSQL: an import is stored once, in one transaction, with a weighted load time', () =>
  runSqlFixture(new URL('./server-log-import.sql', import.meta.url)));

test('Combined log dates are read with their time zone; an unreadable date is null, not a crash', () => {
  assert.equal(parseClfDate('10/Jan/2026:00:30:00 +0100').toISOString(), '2026-01-09T23:30:00.000Z');
  assert.equal(parseClfDate('10/Jan/2026:13:55:36'), null);
  assert.equal(parseClfDate('31/Feb/2026:13:55:36 +0000'), null);
});

test('one visitor with three views counts as one visitor; bots, assets, redirects and errors are not page views', () => {
  const t = '10/Jan/2026:12:00:00 +0000';
  const { rows, totals } = aggregateLog([
    clf('192.0.2.1', t, 'GET /pris?email=a@b.se', 200), clf('192.0.2.1', t, 'GET /pris', 200, 'https://google.com/'), clf('192.0.2.1', t, 'GET /pris/', 304),
    clf('192.0.2.2', t, 'GET /pris', 200),
    clf('192.0.2.3', t, 'GET /pris', 200, '-', 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)'),
    clf('192.0.2.1', t, 'GET /assets/app.js', 200), clf('192.0.2.1', t, 'GET /gammal', 301), clf('192.0.2.1', t, 'POST /form', 200),
    clf('192.0.2.1', t, 'GET /saknas', 404), 'garbage', clf('192.0.2.1', '99/Foo/2026:1', 'GET /', 200),
  ].join('\n'), 'combined', day);
  const sum = (k, url) => rows.filter((r) => !url || r.url === url).reduce((s, r) => s + r[k], 0);
  assert.equal(sum('page_views'), 4);
  assert.equal(sum('unique_visitors', '/pris'), 2);
  assert.equal(sum('status_3xx'), 2);
  assert.equal(sum('status_4xx'), 1);
  assert.deepEqual(totals, { total_lines: 11, processed_lines: 9, failed_lines: 2, objected_lines: 0, bot_lines: 1, asset_lines: 1 });
  assert.ok(!/192\.0\.2|a@b|Mozilla/.test(JSON.stringify(rows)), 'no IP, User-Agent or query string in the result');
  assert.ok(!('country_code' in rows[0]), 'no country is guessed');
});

test('JSON and CSV: a missing load time has no sample; quoted commas stay in their field', () => {
  const json = aggregateLog([
    JSON.stringify({ timestamp: '2026-01-10T10:00:00Z', ip: '192.0.2.1', method: 'GET', url: '/', status: 200, load_time: 300, user_agent: CHROME }),
    JSON.stringify({ timestamp: '2026-01-10T10:00:00Z', ip: '192.0.2.1', method: 'GET', url: '/', status: 200, user_agent: CHROME }),
    JSON.stringify({ timestamp: 'nope', url: '/', status: 200 }), 'null',
  ].join('\n'), 'json', day);
  assert.deepEqual([json.rows[0].load_time_sum, json.rows[0].load_time_samples, json.totals.failed_lines], [300, 1, 2]);
  const csv = aggregateLog(`timestamp,ip,method,url,status,referrer,user_agent\n2026-01-10T10:00:00Z,192.0.2.1,GET,/a,200,,"${CHROME}"`, 'csv', day);
  assert.deepEqual([csv.totals.total_lines, csv.totals.failed_lines, csv.rows[0].url, csv.rows[0].page_views], [1, 0, '/a', 1]);
  assert.deepEqual(splitCsv('a,"b, ""c""",d'), ['a', 'b, "c"', 'd']);
  assert.equal(logPath('https://x.se/a/?q=1#z'), '/a');
});
