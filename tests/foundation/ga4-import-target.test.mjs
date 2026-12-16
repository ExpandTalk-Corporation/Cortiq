// GA4 conversions live in external_conversions_daily (spec 2026-12-16 §4). No function or dashboard file may write
// or read conversion_events rows of type ga4_import, and ga4-import must store through the replace RPC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [p] : [];
  });
}

test('no function or dashboard file mentions the ga4_import event type', () => {
  const hits = [...files(join(ROOT, 'supabase/functions')), ...files(join(ROOT, 'src'))]
    .filter((f) => readFileSync(f, 'utf8').includes('ga4_import'));
  assert.deepEqual(hits, []);
});

test('ga4-import stores through replace_external_conversions and never touches conversion_events', () => {
  const src = readFileSync(join(ROOT, 'supabase/functions/ga4-import/index.ts'), 'utf8');
  assert.match(src, /rpc\('replace_external_conversions'/);
  assert.doesNotMatch(src, /from\('conversion_events'\)/);
  assert.match(src, /name: 'date'/, 'GA4 request carries the date dimension');
});

test('ga4-import pages over a total order and limits a truncated run to its complete days', () => {
  const src = readFileSync(join(ROOT, 'supabase/functions/ga4-import/index.ts'), 'utf8');
  const order = src.slice(src.indexOf('orderBys'), src.indexOf('limit: PAGE_SIZE'));
  for (const dim of ['date', 'pagePath', 'eventName', 'sessionSourceMedium', 'deviceCategory']) {
    assert.match(order, new RegExp(`dimensionName: '${dim}'`), `orderBys sorts on ${dim}`);
  }
  assert.match(src, /p_through: replaceThrough\(report\.rows, report\.truncated, range\.startDate\)/);
});
