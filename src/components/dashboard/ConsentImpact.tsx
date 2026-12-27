import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Cloud, Eye, BarChart3, RefreshCw, TrendingDown, Users } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { fetchAnalyticsAcceptance } from '@/lib/consentAcceptance';
import { consentLayers } from '@/lib/consentLayers';
import { addDays, normalizeTimeZone, todayInZone } from '@/lib/siteTime';
import { rangeBounds } from '@/lib/dashboard/filters';
import { useAggregateStats } from '@/hooks/useAggregateStats';
import type { Site } from '@/types/dashboard';
import { LoadError } from '@/components/dashboard/LoadError';
import { NotMeasured } from '@/components/dashboard/NotMeasured';
import { MeasurementGapNote } from '@/components/dashboard/MeasurementGapNote';
import { useDataQuality } from '@/hooks/useDataQuality';
import { missingDays, neverMeasured } from '@/lib/dataQuality';
import { VendorDaysNote } from '@/components/dashboard/VendorDaysNote';

// The coverage-gap story in four layers:
//   Edge (Cloudflare)      — ALL requests, incl. AI crawlers & non-JS requests
//   Aggregate measurement  — page views without consent (opt-in per site): the all-visitor base
//   CortIQ after consent   — page views of visitors who accepted analytics
//   GA4 (estimated)        — aggregate page views × acceptance
export function ConsentImpact({ selectedSite }: { selectedSite: Site }) {
  const [syncing, setSyncing] = useState(false);
  const aggregateOn = (selectedSite as Site & { aggregate_measurement?: boolean }).aggregate_measurement === true;
  const tz = normalizeTimeZone(selectedSite.timezone);
  const to = todayInZone(tz);
  const from = addDays(to, -29);

  const aggregate = useAggregateStats(selectedSite.id, from, to, aggregateOn);
  const quality = useDataQuality(selectedSite.id, from, to, ['page_views']);
  const missing = missingDays(quality.data ?? [], 'page_views', from, to, to);
  const layers = useQuery({
    queryKey: ['consent-impact', selectedSite.id, from, to, tz],
    queryFn: async () => {
      const { start, end } = rangeBounds(from, to, tz);
      const [acceptance, consented, cf] = await Promise.all([
        fetchAnalyticsAcceptance(supabase, selectedSite.id, start),
        supabase.from('page_views').select('id', { count: 'exact', head: true })
          .eq('site_id', selectedSite.id).gte('viewed_at', start).lt('viewed_at', end),
        // One row per UTC day, so at most 30.
        supabase.from('cloudflare_analytics').select('requests, unique_visitors')
          .eq('site_id', selectedSite.id).gte('day', from).lte('day', to),
      ]);
      if (consented.error) throw consented.error;
      if (consented.count === null) throw new Error('The database returned no page view count');
      if (cf.error) throw cf.error;
      return {
        acceptance,
        consentedPageViews: consented.count,
        edge: cf.data?.length ? {
          requests: cf.data.reduce((s, r) => s + (r.requests || 0), 0),
          uniques: cf.data.reduce((s, r) => s + (r.unique_visitors || 0), 0),
        } : null,
      };
    },
  });

  const syncCloudflare = async () => {
    setSyncing(true);
    try {
      const { data, error } = await supabase.functions.invoke('cloudflare-analytics', {
        body: { site_id: selectedSite.id, days: 30 },
      });
      if (error) { toast.error('Cloudflare sync failed: ' + error.message); return; }
      if ((data as any)?.error) { toast.error('Cloudflare: ' + (data as any).error); return; }
      toast.success(`Cloudflare synced — ${(data as any)?.days_upserted ?? 0} days`);
      await layers.refetch();
    } catch (e) {
      toast.error('Cloudflare sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const error = layers.error ?? aggregate.error;
  const loading = layers.isLoading || aggregate.isLoading;
  const edge = layers.data?.edge ?? null;
  const { allPageViews, acceptancePct, ga4Estimate } = consentLayers({
    aggregate: aggregateOn && aggregate.data ? aggregate.data : null,
    acceptance: layers.data?.acceptance ?? null,
  });
  const fmt = (n: number) => n.toLocaleString('en-US');
  const aggregateHint = aggregateOn
    ? 'Aggregate measurement is on but has counted nothing in this period. Update the snippet on your site.'
    : 'Turn on Aggregate measurement under Configuration → Tracking mode to count page views without consent.';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Consent Impact</h3>
          <p className="text-sm text-muted-foreground">
            How much of your traffic each layer sees, last 30 days.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={syncCloudflare} disabled={syncing}>
          <RefreshCw className={`h-4 w-4 mr-2 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing…' : 'Sync Cloudflare'}
        </Button>
      </div>

      {error && <LoadError error={error} onRetry={() => { layers.refetch(); if (aggregateOn) aggregate.refetch(); }} />}
      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {!error && layers.data && !loading && (
        <>
          {ga4Estimate !== null && (
            <Alert>
              <TrendingDown className="h-4 w-4" />
              <AlertDescription>
                <strong>{acceptancePct}% of banner answers accept analytics.</strong> A tool that waits for consent would see
                about {fmt(ga4Estimate)} of the {fmt(allPageViews!)} page views that aggregate measurement counted (estimate).
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Cloudflare edge</CardTitle>
                <Cloud className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                {edge ? (
                  <>
                    <div className="text-2xl font-bold">{fmt(edge.requests)}</div>
                    <p className="text-xs text-muted-foreground">requests · {fmt(edge.uniques)} daily uniques (sum) · all traffic</p>
                    <VendorDaysNote source="cloudflare" className="mt-1" />
                  </>
                ) : <NotMeasured hint="Add a Cloudflare Zone ID, then sync, to see edge traffic." tab="integrations" action="Open integrations" />}
              </CardContent>
            </Card>

            <Card className="border-primary/40">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Aggregate measurement</CardTitle>
                <Users className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                {allPageViews !== null ? (
                  <>
                    <div className="text-2xl font-bold">{fmt(allPageViews)}</div>
                    <p className="text-xs text-muted-foreground">
                      page views without consent, except visitors who refused · {aggregate.data!.daysWithData} of 30 days with data
                    </p>
                  </>
                ) : <NotMeasured hint={aggregateHint} tab={aggregateOn ? 'setup' : undefined} />}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">CortIQ after consent</CardTitle>
                <Eye className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                {neverMeasured(layers.data.consentedPageViews, missing) ? (
                  <NotMeasured hint="The tracking script has recorded nothing in this period." tab="setup" />
                ) : (
                  <>
                    <div className="text-2xl font-bold">{fmt(layers.data.consentedPageViews)}</div>
                    <p className="text-xs text-muted-foreground">page views of visitors who accepted analytics</p>
                    <MeasurementGapNote missing={missing} error={quality.error} />
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">GA4 (estimated)</CardTitle>
                <BarChart3 className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                {ga4Estimate !== null ? (
                  <>
                    <div className="text-2xl font-bold">{fmt(ga4Estimate)}</div>
                    <p className="text-xs text-muted-foreground">
                      page views · <Badge variant="outline" className="text-xs">{acceptancePct}% acceptance</Badge>
                    </p>
                  </>
                ) : (
                  <NotMeasured hint={allPageViews === null
                    ? 'An estimate needs aggregate measurement as the all-visitor base.'
                    : 'Acceptance appears once visitors have answered the banner.'} />
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <p className="text-xs text-muted-foreground">
        The layers count different things: edge requests are not page views. The GA4 figure is an estimate (aggregate page
        views × banner acceptance), for scale, not a GA4 number. Page views after consent are never multiplied by acceptance again.
      </p>
    </div>
  );
}

export default ConsentImpact;
