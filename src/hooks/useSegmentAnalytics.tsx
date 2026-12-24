import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { percent, ratio } from '@/lib/metrics';
import { conversionRateMetric, mobileVsDesktop, relativeToOverall, spread } from '@/lib/segmentStats';

export interface Segment {
  id: string;
  name: string;
  value: number;
  variance: number;
  impact: 'high' | 'medium' | 'low';
  trend: 'up' | 'down' | 'stable';
  volumeImpact: number;
}

export interface SegmentMetric {
  name: string;
  overallValue: number;
  unit: string;
  varianceScore: number;
  segments: Segment[];
  maxVariance: number;
}

export interface SegmentInsight {
  id: number;
  type: string;
  title: string;
  description: string;
  impact: 'high' | 'medium' | 'low';
  action: string;
  metric: string;
}

type Row = { key: string; sessions: number; converting_sessions: number; conversion_value: number };
const DEVICE_NAMES: Record<string, string> = { mobile: 'Mobile', desktop: 'Desktop', tablet: 'Tablet' };

function buildSegmentAnalytics(stats: { total_sessions?: number; devices?: Row[]; arrivals?: Row[] } | null) {
  const totalSessions = Number(stats?.total_sessions ?? 0);
  if (totalSessions === 0) return { metrics: [] as SegmentMetric[], revenue: null as SegmentMetric | null, insights: [] as SegmentInsight[] };

  const conversionMetric = conversionRateMetric('Conversion rate', (stats?.devices ?? []).map((d) => ({
    id: d.key, name: DEVICE_NAMES[d.key] ?? d.key, sessions: Number(d.sessions), conversions: Number(d.converting_sessions),
    percentage: percent(Number(d.sessions), totalSessions) ?? 0,
  })));

  // Direct vs referred arrival (no referrer vs a referrer).
  const arrivals = stats?.arrivals ?? [];
  const overallRevenue = arrivals.reduce((s, a) => s + Number(a.conversion_value), 0) / totalSessions;
  const revenueSegments: Segment[] = arrivals.map((a) => {
    const value = ratio(Number(a.conversion_value), Number(a.sessions)) ?? 0;
    const volumeImpact = percent(Number(a.sessions), totalSessions) ?? 0;
    return {
      id: a.key, name: a.key === 'direct' ? 'Direct' : 'Referred', value,
      variance: relativeToOverall(value, overallRevenue),
      impact: volumeImpact > 40 ? 'high' : 'medium', trend: 'stable', volumeImpact,
    };
  });
  const revenue: SegmentMetric | null = overallRevenue > 0 ? {
    name: 'Conversion value per session',
    overallValue: overallRevenue,
    unit: '', // conversion values carry no currency
    varianceScore: spread(revenueSegments),
    segments: revenueSegments,
    maxVariance: Math.max(...revenueSegments.map((s) => Math.abs(s.variance))),
  } : null;

  const insights: SegmentInsight[] = [];
  const mobile = conversionMetric.segments.find((s) => s.id === 'mobile');
  const desktop = conversionMetric.segments.find((s) => s.id === 'desktop');
  const gap = mobile && desktop ? mobileVsDesktop(mobile.value, desktop.value) : null;
  if (mobile && gap) {
    insights.push({
      id: 1,
      type: 'high_variance',
      title: gap.worse ? 'Mobile underperforming' : 'Mobile overperforming',
      description: `Mobile's conversion rate is ${gap.pct}% ${gap.worse ? 'lower' : 'higher'} than desktop's`,
      impact: mobile.volumeImpact > 50 ? 'high' : 'medium',
      action: gap.worse ? 'Optimize mobile user experience' : 'Focus more on mobile traffic',
      metric: 'Conversion rate',
    });
  }

  return { metrics: revenue ? [conversionMetric, revenue] : [conversionMetric] as SegmentMetric[], revenue, insights };
}

/** `range` is the global dashboard date filter (inclusive YYYY-MM-DD). */
export function useSegmentAnalytics(siteId: string | null, range: { from: string; to: string }) {
  // Keyed by site and range, so an answer for the site you just left never shows under the new one.
  const query = useQuery({
    queryKey: ['segment-analytics', siteId, range.from, range.to],
    enabled: !!siteId,
    queryFn: async () => {
      // Counted in the database (get_segment_stats): every session in the range, and
      // conversions matched to sessions by ID.
      const { data, error } = await supabase.rpc('get_segment_stats', {
        p_site_id: siteId, p_from: range.from, p_to: range.to,
      });
      if (error) throw error;
      // jsonb RPC: the shape is defined by get_segment_stats.
      return buildSegmentAnalytics(data as unknown as Parameters<typeof buildSegmentAnalytics>[0]);
    },
  });

  return {
    segmentMetrics: query.data?.metrics ?? [],
    revenueMetric: query.data?.revenue ?? null,
    insights: query.data?.insights ?? [],
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
  };
}
