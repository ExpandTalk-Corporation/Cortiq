import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { ga4ErrorText } from '@/lib/ga4Errors';
import { addDays, browserTimeZone, todayInZone } from '@/lib/siteTime';

interface AITrafficData {
  totalSessions: number;
  totalUsers: number;
  platforms: Array<{
    platform: string;
    medium: string;
    sessions: number;
    users: number;
    newUsers: number;
    conversions: number;
    revenue: number;
    avgDuration: number;
    bounceRate: number;
    engagementRate: number;
    pageViews: number;
    conversionRate: number;
  }>;
  dailyTrend: Array<{
    date: string;
    sessions: number;
    users: number;
    conversions: number;
  }>;
  topLandingPages: Array<{
    page: string;
    sessions: number;
    users: number;
  }>;
  summary: {
    totalSessions: number;
    totalUsers: number;
    totalConversions: number;
    totalRevenue: number;
    averageEngagementRate: number;
    averageSessionDuration: number;
    bounceRate: number;
  };
}

/**
 * `period` is either an inclusive YYYY-MM-DD range (the global dashboard date filter) or,
 * for widgets outside the date-aware tabs, a number of days back from today.
 */
export function useAITraffic(siteId: string, period: number | { from: string; to: string } = 30) {
  // GA4 reads these day labels in the property's own zone; the numeric form counts back
  // from the viewer's today (not a UTC day).
  const today = todayInZone(browserTimeZone());
  const { startDate, endDate } = typeof period === 'number'
    ? { startDate: addDays(today, -period), endDate: today }
    : { startDate: period.from, endDate: period.to };

  // Keyed by site and range, so an answer for the site you just left never shows under the new one.
  const query = useQuery({
    queryKey: ['ga4-ai-traffic', siteId, startDate, endDate],
    enabled: !!siteId,
    queryFn: async (): Promise<AITrafficData | null> => {
      const { data: aiData, error: functionError } = await supabase.functions.invoke('ga4-ai-traffic', {
        body: { siteId, startDate, endDate },
      });
      if (functionError) {
        throw new Error(await ga4ErrorText(functionError, aiData, 'Failed to fetch AI traffic data'));
      }
      return aiData ?? null;
    },
  });
  // A failed request shows the error, never the previous numbers.
  const data = query.error ? null : query.data ?? null;

  // Helper functions for data analysis
  const getTopAIPlatform = () => {
    if (!data?.platforms || data.platforms.length === 0) return null;
    return data.platforms[0];
  };

  const getConversionRate = () => {
    if (!data?.summary || data.summary.totalSessions === 0) return 0;
    return (data.summary.totalConversions / data.summary.totalSessions) * 100;
  };

  const getEngagementInsights = () => {
    if (!data?.platforms) return [];
    
    return data.platforms.map(platform => ({
      platform: platform.platform,
      quality: platform.engagementRate > 0.6 ? 'High' : platform.engagementRate > 0.3 ? 'Medium' : 'Low',
      avgDuration: platform.avgDuration,
      bounceRate: platform.bounceRate,
      sessions: platform.sessions
    }));
  };

  return {
    data,
    loading: query.isLoading,
    error: query.error ? query.error.message : null,
    refetch: query.refetch,
    topPlatform: getTopAIPlatform(),
    conversionRate: getConversionRate(),
    engagementInsights: getEngagementInsights()
  };
}