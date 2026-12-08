// tests/foundation/site-day-static.test.mjs
// A report day is the site's local day (sites.timezone). Cutting an ISO timestamp to its first
// 10 characters gives the UTC day, so new uses in Edge Functions must go through
// _shared/site-time.ts (dayInZone / todayInZone / siteTimeZone) unless the day is not a site's
// report day. Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = 'supabase/functions';
const UTC_DAY = /toISOString\(\)\s*\.\s*(?:split\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]|slice\(\s*0\s*,\s*10\s*\)|substring\(\s*0\s*,\s*10\s*\))/g;

// path → [allowed count, why the UTC day is right there]
const ALLOWED = {
  '_shared/site-time.ts': [1, 'the helper itself (UTC calendar arithmetic)'],
  '_shared/report-range.ts': [3, 'validates YYYY-MM-DD input; legacy `year` range for GA4 (property time zone)'],
  '_shared/gsc-periods.ts': [1, 'Search Console API dates (Pacific time, set by Google)'],
  '_shared/google-ads-setup.ts': [1, 'Google Ads click_view age, account time zone handled by the caller'],
  '_shared/ga4-guard.ts': [2, 'validates YYYY-MM-DD input; GA4 Data API date arithmetic (property time zone)'],
  '_shared/mcp/input.ts': [1, 'validates YYYY-MM-DD input; not a bucket'],
  '_shared/mcp/tools/common.ts': [2, 'MCP tool windows are still UTC days; move to windowInZone in a follow-up'],
  '_shared/mcp/tools/traffic.ts': [1, 'MCP daily_visitors zero-fill is still UTC days; follow-up with common.ts'],
  '_shared/gtm-audit/rules/destinations.ts': [1, 'dates of a GTM export file, not traffic'],
  '_shared/gtm-audit/rules/hygiene.ts': [1, 'dates of a GTM export file, not traffic'],
  '_shared/gtm-audit/sheets.ts': [1, 'dates of a GTM export file, not traffic'],
  'click-fraud-analysis/index.ts': [1, 'Google Ads API dates; days follow the Ads account time zone (p_tz)'],
  'cloudflare-analytics/index.ts': [1, 'Cloudflare GraphQL API dates are UTC'],
  'bing-webmaster-data/index.ts': [4, 'Bing Webmaster API dates'],
  'ga4-search-terms/index.ts': [1, 'GA4 Data API dates (GA4 property time zone)'],
  'generate-dashboard-insights/index.ts': [2, 'validates a YYYY-MM-DD range; not a bucket'],
  'analytics-content/index.ts': [2, 'legacy company-level content API (analytics_summary has no site); phase 2'],
  'link-click-counter/index.ts': [1, 'link_click_counts stays on UTC days in phase 1 (aggregate rollups); phase 2'],
};

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|js|mjs)$/.test(name) && !/\.test\./.test(name)) yield p;
  }
}

test('no new UTC-day cuts of timestamps in Edge Functions', () => {
  const found = {};
  for (const f of files(ROOT)) {
    const n = (readFileSync(f, 'utf8').match(UTC_DAY) ?? []).length;
    if (n) found[relative(ROOT, f).split(sep).join('/')] = n;
  }
  for (const [file, n] of Object.entries(found)) {
    const allowed = ALLOWED[file];
    assert.ok(allowed, `${file}: ${n} × toISOString() cut to a day. A site's report day must use dayInZone/todayInZone from _shared/site-time.ts; if it is not a report day, add the file to ALLOWED with the reason.`);
    assert.ok(n <= allowed[0], `${file}: ${n} UTC-day cuts, allow-list has ${allowed[0]}. Use _shared/site-time.ts for report days.`);
  }
  for (const file of Object.keys(ALLOWED)) {
    assert.ok(found[file], `${file} no longer cuts a UTC day: remove it from ALLOWED`);
  }
});

test('simple daily rollups and assistant windows use the site day', () => {
  const uses = {
    'content-tracking/index.ts': /dayInZone\(new Date\(\), await siteTimeZone\(supabase, siteId\)\)/,
    'funnel-analyzer/index.ts': /dayInZone\(new Date\(\), await siteTimeZone\(supabase, siteId\)\)/,
    'track-navigation/index.ts': /dayInZone\(new Date\(\), await siteTimeZone\(/,
    'pixel-tracking/index.ts': /p_date: dayInZone\(new Date\(\), await siteTimeZone\(supabase, siteId\)\)/,
    'import-server-logs/index.ts': /p_date: dayInZone\(logEntry\.timestamp, siteTz\)/,
    'ab-test-calculator/index.ts': /dayInZone\(new Date\(\), await siteTimeZone\(supabase, test\.site_id\)\)/,
    'ai-assistant/index.ts': /windowInZone\(input\.since, input\.until, tz\)/,
  };
  for (const [file, re] of Object.entries(uses)) {
    assert.match(readFileSync(join(ROOT, file), 'utf8'), re, file);
  }
});
