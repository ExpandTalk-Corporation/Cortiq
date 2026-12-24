import React, { useState } from 'react';
import { HeatmapVisualization } from '@/components/dashboard/HeatmapVisualization';
import { ScrollDepthChart } from '@/components/dashboard/ScrollDepthChart';
import { PageSelector } from '@/components/dashboard/PageSelector';
import { HeatmapFilters } from '@/components/dashboard/HeatmapFilters';
import { MobileHeatmapInsights } from '@/components/dashboard/MobileHeatmapInsights';
import { useHeatmapData, type HeatmapFilters as HeatmapFiltersType } from '@/hooks/useHeatmapData';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { LoadError } from '@/components/dashboard/LoadError';

interface HeatmapTabProps {
  siteId: string | null;
  selectedSite?: any;
}

export function HeatmapTab({ siteId }: HeatmapTabProps) {
  // Site-local report days: `bounds` are their instants (end exclusive).
  const { filters: globalFilters, bounds } = useDashboardFilters();
  const [filters, setFilters] = useState<HeatmapFiltersType>({
    deviceType: 'all',
    days: 365, // Show all available data by default
    interactionType: 'click'
  });

  const { 
    heatmapData, 
    scrollCounts,
    topPages, 
    selectedUrl, 
    setSelectedUrl, 
    loading,
    error,
    reloadPages,
    loadHeatmapData
  } = useHeatmapData(siteId);

  // Device, type and period changes apply at once (the Apply button reloads the same view).
  const handleFiltersChange = (newFilters: HeatmapFiltersType) => {
    setFilters(newFilters);
  };

  const handleApplyFilters = () => {
    loadHeatmapData(filters, bounds);
  };

  const isMobileFilter = filters.deviceType === 'mobile';

  React.useEffect(() => {
    loadHeatmapData(filters, bounds);
    // loadHeatmapData is recreated every render; the inputs below are what decide the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, selectedUrl, filters.deviceType, filters.days, filters.interactionType, bounds.start, bounds.end]);

  const days = filters.days ?? 365;
  const periodLabel = days < 365
    ? `Last ${days} days`
    : `${globalFilters.from} – ${globalFilters.to}`;

  return (
    <div className="space-y-6">
      <PageSelector 
        siteId={siteId || ''}
        selectedPage={selectedUrl}
        onPageChange={setSelectedUrl}
        placeholder={loading && topPages.length === 0 ? 'Loading pages...' : topPages.length ? 'Select page for heatmap analysis' : 'No heatmap data in this period'}
        pages={topPages.map((p) => ({ url: p.url, detail: `${p.clicks} clicks · ${p.scrolls} scroll events` }))}
      />
      
      {error && <LoadError error={error} onRetry={() => { reloadPages(); loadHeatmapData(filters, bounds); }} />}

      {/* Visualization first; filters refine it below. */}
      {error ? null : filters.interactionType === 'scroll' ? (
        <ScrollDepthChart
          counts={scrollCounts}
          selectedUrl={selectedUrl}
          loading={loading}
        />
      ) : (
        <HeatmapVisualization
          heatmapData={heatmapData}
          selectedUrl={selectedUrl}
          loading={loading}
          filters={filters}
          siteId={siteId}
          periodLabel={periodLabel}
        />
      )}

      <HeatmapFilters 
        filters={filters}
        onFiltersChange={handleFiltersChange}
        onApplyFilters={handleApplyFilters}
        loading={loading}
      />
      
      {/* Mobile-specific insights when mobile filter is active */}
      {isMobileFilter && !error && (
        <MobileHeatmapInsights 
          heatmapData={heatmapData}
          loading={loading}
        />
      )}
      
    </div>
  );
}