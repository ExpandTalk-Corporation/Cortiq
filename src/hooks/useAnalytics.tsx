import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Analytics } from '@/types/dashboard';
import type { FilterParams } from '@/hooks/useFilterParams';

// Server-side shape returned by public.get_analytics_summary(p_site_id, p_from, p_to, p_path, p_segment).
interface AnalyticsSummary {
  total_page_views: number;
  total_sessions: number;
  engaged_sessions: number;
  avg_session_duration: number;
  avg_engagement_time: number;
  top_pages: { url: string; views: number }[] | null;
  device_breakdown: Record<string, number> | null;
}

// React Query keys the result by site, range and filters, so a slow answer for the site you just left can
// never overwrite the one you switched to (the old useEffect + setState version could).
// `bounds` are the instants of the site-local report days from the dashboard filters (end exclusive).
export function useAnalytics(siteId: string | null, bounds: { start: string; end: string }, filterParams?: FilterParams) {
  const query = useQuery({
    queryKey: ['analytics-summary', siteId, bounds.start, bounds.end, filterParams?.p_path ?? null, filterParams?.p_segment ?? null],
    enabled: !!siteId,
    queryFn: async (): Promise<Analytics> => {
      // All counting/aggregation happens server-side in one call — no row fetching,
      // no client-side truncation at Supabase's 1000-row default. Ownership is enforced
      // inside the RPC (site must belong to auth.uid()).
      const { data, error } = await supabase.rpc('get_analytics_summary', {
        p_site_id: siteId!,
        p_from: bounds.start,
        p_to: new Date(Date.parse(bounds.end) - 1).toISOString(), // the RPC's end is inclusive
        p_path: filterParams?.p_path ?? null,
        p_segment: filterParams?.p_segment ?? null,
      });
      if (error) {
        console.error('Error loading analytics:', error);
        throw error;
      }

      // jsonb RPC: the shape is defined by get_analytics_summary.
      const s = (data as unknown as AnalyticsSummary | null) ?? ({} as AnalyticsSummary);
      const totalSessions = s.total_sessions ?? 0;
      const totalPageViews = s.total_page_views ?? 0;
      const avgSessionDuration = s.avg_session_duration ?? 0;

      const engagementRate = totalSessions > 0 ? (s.engaged_sessions ?? 0) / totalSessions * 100 : 0;
      // Total time across all sessions ÷ pageviews (mirrors the previous derivation).
      const averageTimeOnSite = totalPageViews > 0
        ? (avgSessionDuration * totalSessions) / totalPageViews
        : 0;

      const deviceEntries = Object.entries(s.device_breakdown ?? {});
      const deviceBreakdown = deviceEntries.map(([device, count]) => ({
        device,
        count,
        percentage: totalSessions > 0 ? (count / totalSessions) * 100 : 0,
      }));

      return {
        totalSessions,
        totalPageViews,
        averageSessionDuration: Math.round(avgSessionDuration),
        averageEngagementTime: Math.round(s.avg_engagement_time ?? 0),
        engagementRate: Math.round(engagementRate * 10) / 10, // One decimal
        averageTimeOnSite: Math.round(averageTimeOnSite),
        topPages: s.top_pages ?? [],
        deviceBreakdown,
      };
    },
  });

  return { analytics: query.data ?? null, error: query.error, refetch: query.refetch };
}
