// Data of the previous site must never show, or be saved, under the site just switched to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

test('everything below the site picker is remounted per site', () => {
  assert.match(read('pages/Dashboard.tsx'), /<UTMSegmentProvider key=\{selectedSite\.id\}/);
  assert.match(read('components/dashboard/DashboardHeader.tsx'), /<AIAssistantPanel\s+key=\{selectedSite\?\.id\}/);
});

test('the hooks outside that boundary key or guard their own requests', () => {
  for (const f of ['hooks/useAnalytics.tsx', 'hooks/useDashboardInsights.tsx', 'hooks/useHasConversions.ts']) {
    assert.match(read(f), /queryKey(?::| =) \['[a-z-]+', siteId/, f);
    assert.doesNotMatch(read(f), /useEffect\(/, f);
  }
  const sites = read('hooks/useSites.tsx');
  assert.match(sites, /setSelectedSite\(\(current\) => selectedAfterReload\(data \?\? \[\], current\)\)/);
});
