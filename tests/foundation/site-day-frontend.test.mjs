// tests/foundation/site-day-frontend.test.mjs
// Dashboard components and hooks that were converted to the site's report zone (timezone phase 2).
// Browser-local `dateRange` Dates turned into instants, or a timestamp cut to its first 10 characters,
// give the viewer's or the UTC day instead of the site's day. These files must take `bounds`/`filters`
// from the dashboard filters context or the site-time helpers instead.
// Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md ("Frontend follow-ups (phase 2, done)").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// file → a pattern that shows it takes the site's days (context bounds/filters or a site-time helper)
const FILES = {
  'src/components/dashboard/tabs/AnalyticsTab.tsx': /useDashboardFilters\(\)/,
  'src/components/dashboard/tabs/AgentOpsTab.tsx': /bounds\.start, bounds\.end/,
  // Customer value: the global filter days (site days) go to get_customer_value, which reads them in the site zone.
  'src/hooks/useCustomerValue.ts': /const p_from = filters\.from;/,
  'src/components/dashboard/ContentTrackingAdvanced.tsx': /\.lt\('page_views\.viewed_at', bounds\.end\)/,
  'src/components/dashboard/ExportButton.tsx': /todayInZone\(reportTimeZone\)/,
  'src/components/dashboard/TopPagesData.tsx': /'top-pages', siteId, from, to, timeZone/,
  'src/components/dashboard/TrafficSourcesAnalysis.tsx': /\[siteId, fromDay, toDay, timeZone, filterKey\]/,
  'src/components/dashboard/ServerLogAnalytics.tsx': /useServerLogAnalytics\(siteId, \{ from: filters\.from, to: filters\.to \}\)/,
  'src/components/dashboard/NavigationAnalytics.tsx': /useNavigationAnalytics\(siteId, selectedSite\?\.timezone\)/,
  'src/hooks/useAgentTelemetry.ts': /from\?: string, to\?: string/,
  'src/hooks/useAITraffic.tsx': /todayInZone\(browserTimeZone\(\)\)/,
  'src/hooks/useNavigationAnalytics.tsx': /todayInZone\(normalizeTimeZone\(timeZone\)\)/,
  'src/hooks/useServerLogAnalytics.tsx': /'server-log-analytics', siteId, range\.from, range\.to/,
  'src/hooks/useCoverageByCountry.ts': /todayInZone\(normalizeTimeZone\(site\?\.timezone\), now\)/,
  'src/hooks/usePixelReadiness.ts': /todayInZone\(normalizeTimeZone\(site\.timezone\), new Date\(now\)\)/,
};

const BAD = [
  [/dateRange\??\.(?:from|to)\??\.toISOString\(\)/, 'browser-local dateRange Date turned into an instant'],
  [/toISOString\(\)\s*\.\s*(?:split\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]|slice\(\s*0\s*,\s*10\s*\)|substring\(\s*0\s*,\s*10\s*\))/, 'UTC day cut of an instant'],
  [/\.(?:hour|created_at|started_at|viewed_at|timestamp)\s*\.\s*(?:split\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]|slice\(\s*0\s*,\s*10\s*\))/, 'UTC day cut of a stored timestamp'],
];

test('converted dashboard files cut no UTC or browser-local days', () => {
  for (const file of Object.keys(FILES)) {
    const src = readFileSync(file, 'utf8');
    for (const [re, why] of BAD) {
      assert.ok(!re.test(src), `${file}: ${why}. Use bounds/filters from useDashboardFilters() or dayInZone/todayInZone from src/lib/siteTime.`);
    }
  }
});

test('converted dashboard files take the site days', () => {
  for (const [file, re] of Object.entries(FILES)) {
    assert.match(readFileSync(file, 'utf8'), re, `${file} no longer takes its days from the site zone`);
  }
});

test('AnalyticsTab and the tab callers no longer pass browser dateRange instants', () => {
  const tabs = readFileSync('src/components/dashboard/DashboardTabs.tsx', 'utf8');
  for (const name of ['AnalyticsTab', 'AgentOpsTab', 'ContentTrackingAdvanced', 'ServerLogAnalytics']) {
    const m = tabs.match(new RegExp(`<${name}\\b[^>]*>`));
    assert.ok(m, `${name} is rendered in DashboardTabs`);
    assert.ok(!/dateRange=/.test(m[0]), `${name} still gets a dateRange prop`);
  }
});
