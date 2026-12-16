import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, Search, MousePointer, Eye, AlertTriangle, CheckCircle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import type { Site } from '@/types/dashboard';
import { VendorDaysNote } from '@/components/dashboard/VendorDaysNote';

// Only values Bing returns; null means Bing did not report it.
interface BingWebmasterData {
  siteUrl: string;
  searchPerformance: {
    totalClicks: number;
    totalImpressions: number;
    averageCTR: number | null;
    averagePosition: number | null;
    topQueries: Array<{ query: string; clicks: number; impressions: number }>;
  } | null;
  crawlStats: {
    days: number;
    crawledPages: number;
    crawlErrors: number;
    inIndex: number | null;
    blockedByRobotsTxt: number | null;
  } | null;
}

interface BingWebmasterDashboardProps {
  selectedSite: Site;
  onDisconnect: () => void;
}

const show = (v: number | null | undefined, suffix = '') => (v === null || v === undefined ? '–' : `${v.toLocaleString()}${suffix}`);

export function BingWebmasterDashboard({ selectedSite, onDisconnect }: BingWebmasterDashboardProps) {
  const [data, setData] = useState<BingWebmasterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    supabase.functions
      .invoke('bing-webmaster-data', { body: { action: 'data', site_id: selectedSite.id } })
      .then(({ data: result, error: fnError }) => {
        if (cancelled) return;
        if (fnError || !result || result.error) throw new Error('Could not fetch data from Bing Webmaster Tools');
        setData(result as BingWebmasterData);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unknown error fetching Bing data');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSite.id]);

  const header = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Search className="h-5 w-5" />
        <h3 className="text-xl font-semibold">Bing Webmaster Tools</h3>
        {data && <Badge variant="outline">{data.siteUrl}</Badge>}
      </div>
      <Button variant="outline" size="sm" onClick={onDisconnect}>Disconnect</Button>
    </div>
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <Loader2 className="h-8 w-8 animate-spin" />
        <span className="ml-2">Fetching data from Bing Webmaster Tools...</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        {header}
        <Alert variant={error ? 'destructive' : 'default'}>
          <AlertDescription>{error ?? 'No data available from Bing Webmaster Tools.'}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const perf = data.searchPerformance;
  const crawl = data.crawlStats;

  return (
    <div className="space-y-6">
      {header}
      <VendorDaysNote source="bing" />

      <Card>
        <CardHeader>
          <CardTitle>Bing search performance</CardTitle>
        </CardHeader>
        <CardContent>
          {!perf ? (
            <p className="text-sm text-muted-foreground">Bing did not return query statistics.</p>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <MousePointer className="h-4 w-4 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">Clicks</span>
                  </div>
                  <div className="text-2xl font-bold">{show(perf.totalClicks)}</div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Eye className="h-4 w-4 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">Impressions</span>
                  </div>
                  <div className="text-2xl font-bold">{show(perf.totalImpressions)}</div>
                </div>
                <div className="space-y-2">
                  <span className="text-sm text-muted-foreground">CTR</span>
                  <div className="text-2xl font-bold">{show(perf.averageCTR, '%')}</div>
                </div>
                <div className="space-y-2">
                  <span className="text-sm text-muted-foreground">Average position</span>
                  <div className="text-2xl font-bold">{show(perf.averagePosition)}</div>
                </div>
              </div>

              {perf.topQueries.length > 0 && (
                <div className="mt-6">
                  <h4 className="font-semibold mb-3">Top queries in Bing</h4>
                  <div className="space-y-2">
                    {perf.topQueries.map((query) => (
                      <div key={query.query} className="flex justify-between items-center p-2 rounded-lg bg-muted/50">
                        <span className="font-medium">{query.query}</span>
                        <div className="flex gap-4 text-sm text-muted-foreground">
                          <span>{query.clicks} clicks</span>
                          <span>{query.impressions} impressions</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Crawling and index</CardTitle>
        </CardHeader>
        <CardContent>
          {!crawl ? (
            <p className="text-sm text-muted-foreground">Bing did not return crawl statistics.</p>
          ) : (
            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Days reported</span>
                <span>{crawl.days}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Pages crawled</span>
                <span>{show(crawl.crawledPages)}</span>
              </div>
              <div className="flex justify-between">
                <span className="flex items-center gap-2 text-muted-foreground">
                  <AlertTriangle className="h-4 w-4 text-red-600" />
                  Crawl errors
                </span>
                <span className="text-red-600">{show(crawl.crawlErrors)}</span>
              </div>
              <div className="flex justify-between">
                <span className="flex items-center gap-2 text-muted-foreground">
                  <CheckCircle className="h-4 w-4 text-green-600" />
                  Pages in index (latest day)
                </span>
                <span>{show(crawl.inIndex)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Blocked by robots.txt (latest day)</span>
                <span>{show(crawl.blockedByRobotsTxt)}</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
