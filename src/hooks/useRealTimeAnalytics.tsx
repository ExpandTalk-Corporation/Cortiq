import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { loadErrorText } from '@/lib/loadError';

export interface RealTimeStats {
  activeVisitors: number;
  pageViewsToday: number;
  topPage: { url: string; views: number } | null;
  deviceBreakdown: { desktop: number; mobile: number; tablet: number };
  lastUpdated: Date;
}

// Server-side shape returned by public.get_realtime_stats(p_site_id).
interface RealtimeStatsRow {
  active_visitors: number;
  page_views_today: number;
  top_page: { url: string; views: number } | null;
  device_breakdown: Record<string, number> | null;
}

const EMPTY: RealTimeStats = {
  activeVisitors: 0, pageViewsToday: 0, topPage: null, deviceBreakdown: { desktop: 0, mobile: 0, tablet: 0 }, lastUpdated: new Date(0),
};

export function useRealTimeAnalytics(siteId: string | null) {
  // Keyed by site, so an answer for the site you just left never shows under the new one.
  const query = useQuery({
    queryKey: ['realtime-stats', siteId],
    enabled: !!siteId,
    refetchInterval: 30_000,
    queryFn: async (): Promise<RealTimeStats> => {
      // Active visitors, page views today, top page and device split are all computed
      // server-side in one call (no unbounded row fetch, no 1000-row truncation).
      const { data, error } = await supabase.rpc('get_realtime_stats', { p_site_id: siteId! });
      if (error) throw error;

      // jsonb RPC: the shape is defined by get_realtime_stats.
      const row = (data as unknown as RealtimeStatsRow | null) ?? ({} as RealtimeStatsRow);

      // Fold arbitrary device_type values into the desktop/mobile/tablet buckets.
      const deviceBreakdown = { desktop: 0, mobile: 0, tablet: 0 };
      for (const [device, count] of Object.entries(row.device_breakdown ?? {})) {
        const d = device.toLowerCase();
        deviceBreakdown[d.includes('mobile') ? 'mobile' : d.includes('tablet') ? 'tablet' : 'desktop'] += count;
      }

      return {
        activeVisitors: row.active_visitors ?? 0,
        pageViewsToday: row.page_views_today ?? 0,
        topPage: row.top_page ?? null,
        deviceBreakdown,
        lastUpdated: new Date(),
      };
    },
  });

  return {
    // A failed refresh keeps no old numbers on screen: the widget shows the error instead.
    stats: query.data ?? EMPTY,
    loading: query.isLoading,
    error: query.error ? loadErrorText(query.error) : null,
    refresh: query.refetch,
  };
}
