import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DeviceBreakdown } from '@/components/dashboard/DeviceBreakdown';
import { PageFunnelAnalyzer } from '@/components/dashboard/PageFunnelAnalyzer';
import { TrafficSourcesAnalysis } from '@/components/dashboard/TrafficSourcesAnalysis';
import { LoadError } from '@/components/dashboard/LoadError';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import type { Analytics, Site } from '@/types/dashboard';

interface AnalyticsTabProps {
  selectedSite: Site;
  analytics: Analytics | null;
  analyticsError?: unknown;
  onRetryAnalytics?: () => unknown;
}

export function AnalyticsTab({ selectedSite, analytics, analyticsError, onRetryAnalytics }: AnalyticsTabProps) {
  // Site-local report days (YYYY-MM-DD); `to` is already clamped to today in the site's zone.
  const { filters } = useDashboardFilters();
  const startDate = filters.from;
  const endDate = filters.to;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Traffic Sources from Google Analytics */}
      <TrafficSourcesAnalysis
        siteId={selectedSite.id}
        startDate={startDate}
        endDate={endDate}
        selectedSite={selectedSite}
      />

      {/* Funnel Analysis */}
      {/* Keyed by site: a new site starts with an empty page choice instead of the last site's page. */}
      <PageFunnelAnalyzer key={selectedSite.id} siteId={selectedSite.id} />

      <div className="grid gap-6 md:grid-cols-2">
        {analyticsError ? <LoadError error={analyticsError} onRetry={onRetryAnalytics} what="devices" />
          : analytics && <DeviceBreakdown deviceBreakdown={analytics.deviceBreakdown} />}

        <Card>
          <CardHeader>
            <CardTitle>Performance metrics</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-sm text-muted-foreground">
              <p>• Traffic sources: ✅ Implemented (Google Analytics)</p>
              <p>• Conversion rate: ✅ Implemented (Funnel Analyzer)</p>
              <p>• Form analysis: ✅ Implemented (Funnel Analyzer)</p>
              <p>• Load time: Coming soon</p>
              <p>• Core Web Vitals: Coming soon</p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}