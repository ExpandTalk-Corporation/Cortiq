import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { ga4ErrorText } from '@/lib/ga4Errors';
import { percent, ratio } from '@/lib/metrics';

export interface GASegment {
  id: string;
  name: string;
  sessions: number;
  /** null when the source has no visitor count (CortIQ keeps no visitor ID). */
  users: number | null;
  conversions: number;
  /** Percent. */
  conversionRate: number;
  /** Percent; null when the source does not report it. */
  bounceRate: number | null;
  avgSessionDuration: number | null;
  /** Share of all sessions, in percent. */
  percentage: number;
}

/** Stable key for lookups; `name` is display copy and may change. */
export type GASegmentKey = 'device' | 'channel' | 'geo' | 'behavior';

export interface GASegmentMetric {
  key: GASegmentKey;
  name: string;
  totalValue: number;
  unit: string;
  segments: GASegment[];
}

interface GARow {
  sessions: number; users: number; conversions: number; conversionRate: number; bounceRate: number; avgSessionDuration: number;
  deviceCategory?: string; channelGrouping?: string; country?: string; userType?: string;
}

const DEVICE_NAMES: Record<string, string> = { mobile: 'Mobile', desktop: 'Desktop', tablet: 'Tablet' };
const USER_TYPE_NAMES: Record<string, string> = { new: 'New users', returning: 'Returning users' };

/** `range` is the global dashboard date filter (inclusive YYYY-MM-DD). */
export function useGASegmentAnalytics(siteId: string | null, range: { from: string; to: string }) {
  const { from: startDate, to: endDate } = range;

  // First-party fallback, counted in the database (get_segment_stats). Devices only.
  const loadFirstParty = async (siteId: string): Promise<GASegmentMetric[]> => {
    const { data, error } = await supabase.rpc('get_segment_stats', {
      p_site_id: siteId, p_from: startDate, p_to: endDate,
    });
    if (error) throw error;
    // jsonb RPC: the shape is defined by get_segment_stats.
    const stats = data as unknown as {
      total_sessions?: number;
      devices?: { key: string; sessions: number; converting_sessions: number; duration_seconds: number }[];
    } | null;
    const totalSessions = Number(stats?.total_sessions ?? 0);
    if (totalSessions === 0) return [];
    return [{
      key: 'device',
      name: 'Device segment (internal data)',
      totalValue: totalSessions,
      unit: 'sessions',
      segments: (stats?.devices ?? []).map((d) => {
        const sessions = Number(d.sessions);
        const conversions = Number(d.converting_sessions);
        return {
          id: d.key,
          name: DEVICE_NAMES[d.key] ?? d.key,
          sessions,
          users: null,
          conversions,
          conversionRate: percent(conversions, sessions) ?? 0,
          bounceRate: null,
          avgSessionDuration: ratio(Number(d.duration_seconds), sessions),
          percentage: percent(sessions, totalSessions) ?? 0,
        };
      }),
    }];
  };

  // Keyed by site and range, so an answer for the site you just left never shows under the new one.
  const query = useQuery({
    queryKey: ['ga-segment-analytics', siteId, startDate, endDate],
    enabled: !!siteId,
    queryFn: async (): Promise<{ metrics: GASegmentMetric[]; hasGAIntegration: boolean; fromGA: boolean; gaError: string | null }> => {
      const { data: site, error: siteError } = await supabase
        .from('sites')
        .select('ga_integration_enabled, ga_property_id')
        .eq('id', siteId!)
        .single();
      if (siteError) throw siteError;
      if (!site?.ga_integration_enabled || !site?.ga_property_id) {
        return { metrics: [], hasGAIntegration: false, fromGA: false, gaError: null };
      }

      const { data: gaData, error } = await supabase.functions.invoke('ga4-segment-data', {
        body: { siteId, startDate, endDate },
      });
      if (error || !gaData?.deviceSegments) {
        const gaError = error ? await ga4ErrorText(error, gaData, 'Could not load Google Analytics segment data') : null;
        return { metrics: await loadFirstParty(siteId!), hasGAIntegration: true, fromGA: false, gaError };
      }

      const total = Number(gaData.totalSessions);
      const metric = (key: GASegmentKey, name: string, rows: GARow[] | undefined, id: keyof GARow, names: Record<string, string> = {}): GASegmentMetric => ({
        key, name, totalValue: total, unit: 'sessions',
        segments: (rows ?? []).map((r) => ({
          id: String(r[id]),
          name: names[String(r[id])] ?? String(r[id]),
          sessions: r.sessions,
          users: r.users,
          conversions: r.conversions,
          conversionRate: r.conversionRate,
          bounceRate: r.bounceRate * 100, // GA4 reports a fraction
          avgSessionDuration: r.avgSessionDuration,
          percentage: percent(r.sessions, total) ?? 0,
        })),
      });
      return {
        hasGAIntegration: true, fromGA: true, gaError: null,
        metrics: [
          metric('device', 'Device segment', gaData.deviceSegments, 'deviceCategory', DEVICE_NAMES),
          metric('channel', 'Channel segment', gaData.channelSegments, 'channelGrouping'),
          metric('geo', 'Geographic segments', gaData.geoSegments, 'country'),
          metric('behavior', 'User behavior', gaData.behaviorSegments, 'userType', USER_TYPE_NAMES),
        ],
      };
    },
  });

  return {
    segmentMetrics: query.data?.metrics ?? [],
    hasGAIntegration: query.data?.hasGAIntegration ?? false,
    /** False when `segmentMetrics` are CortIQ's own numbers (GA4 failed or returned nothing). */
    fromGA: query.data?.fromGA ?? false,
    gaError: query.data?.gaError ?? null,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
  };
}
