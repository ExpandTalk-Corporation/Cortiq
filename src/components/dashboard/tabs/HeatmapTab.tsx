import React, { useState } from 'react';
import { HeatmapVisualization } from '@/components/dashboard/HeatmapVisualization';
import { ScrollDepthChart } from '@/components/dashboard/ScrollDepthChart';
import { PageSelector } from '@/components/dashboard/PageSelector';
import { HeatmapFilters } from '@/components/dashboard/HeatmapFilters';
import { MobileHeatmapInsights } from '@/components/dashboard/MobileHeatmapInsights';
import { useHeatmapData, type HeatmapFilters as HeatmapFiltersType } from '@/hooks/useHeatmapData';
import type { HeatmapPoint } from '@/types/dashboard';
import type { DateRange } from 'react-day-picker';

interface HeatmapTabProps {
  siteId: string | null;
  selectedSite?: any;
  dateRange?: DateRange;
}

export function HeatmapTab({ siteId, selectedSite, dateRange }: HeatmapTabProps) {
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
    loadHeatmapData
  } = useHeatmapData(siteId);

  const dr = dateRange?.from && dateRange?.to ? { from: dateRange.from, to: dateRange.to } : undefined;

  // Device, type and period changes apply at once (the Apply button reloads the same view).
  const handleFiltersChange = (newFilters: HeatmapFiltersType) => {
    setFilters(newFilters);
  };

  const handleApplyFilters = () => {
    loadHeatmapData(filters, dr);
  };

  const isMobileFilter = filters.deviceType === 'mobile';

  React.useEffect(() => {
    loadHeatmapData(filters, dr);
    // loadHeatmapData is recreated every render; the inputs below are what decide the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, selectedUrl, filters.deviceType, filters.days, filters.interactionType, dr?.from.getTime(), dr?.to.getTime()]);

  const days = filters.days ?? 365;
  const periodLabel = days < 365
    ? `Last ${days} days`
    : dr ? `${dr.from.toLocaleDateString('sv-SE')} – ${dr.to.toLocaleDateString('sv-SE')}` : 'Last 365 days';

  return (
    <div className="space-y-6">
      <PageSelector 
        siteId={siteId || ''}
        selectedPage={selectedUrl}
        onPageChange={setSelectedUrl}
        placeholder={loading && topPages.length === 0 ? 'Loading pages...' : topPages.length ? 'Select page for heatmap analysis' : 'No heatmap data in this period'}
        pages={topPages.map((p) => ({ url: p.url, detail: `${p.clicks} clicks · ${p.scrolls} scroll events` }))}
      />
      
      {/* Visualization first; filters refine it below. */}
      {filters.interactionType === 'scroll' ? (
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
      {isMobileFilter && (
        <MobileHeatmapInsights 
          heatmapData={heatmapData}
          loading={loading}
        />
      )}
      
    </div>
  );
}