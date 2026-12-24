import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useConversionGoalHealth } from '@/hooks/useConversionGoalHealth';
import { fetchAnalyticsAcceptance } from '@/lib/consentAcceptance';
import { toAggregateSummary } from '@/lib/aggregateStats';
import { matchesGoal } from '@/lib/goalMatching';
import {
  assessPixelReadiness, effectiveGoalStatus, readinessSource,
  type PrimaryGoalStatus, type ReadinessResult, type ReadinessSource,
} from '@/lib/pixelReadiness';
import { readAllRows } from '@/lib/readAllRows';
import type { Site } from '@/types/dashboard';
import { addDays, normalizeTimeZone, todayInZone } from '@/lib/siteTime';

type ReadinessSite = Site & {
  aggregate_measurement?: boolean;
  conversion_goals?: unknown;
  google_ads_customer_id?: string | null;
  google_ads_enabled?: boolean | null;
};

type ReadinessGoal = { id?: string; name?: string; type?: string; selector?: string; is_primary?: boolean };

export interface PixelReadiness extends ReadinessResult {
  primaryGoalName: string | null;
  conversions: number;
  acceptanceRate: number | null;
  source: ReadinessSource;
}

const DAY = 24 * 60 * 60 * 1000;
const rpc = supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export function usePixelReadiness(selectedSite: Site) {
  const site = selectedSite as ReadinessSite;
  const health = useConversionGoalHealth(site.id);
  const goals = Array.isArray(site.conversion_goals) ? (site.conversion_goals as ReadinessGoal[]) : [];
  const primary = goals.find((g) => g?.is_primary && typeof g.id === 'string' && typeof g.name === 'string') ?? null;
  const aggregate = site.aggregate_measurement === true;
  const primaryStatus = (health.data ?? []).find((h) => h.goalId === primary?.id)?.status ?? null;
  const source = readinessSource(primary?.type, aggregate);

  const query = useQuery({
    queryKey: ['pixel-readiness', site.id, site.timezone ?? null, primary?.id ?? null, source, primaryStatus],
    enabled: !!site.id && health.isSuccess,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<PixelReadiness> => {
      const now = Date.now();
      const sinceIso = new Date(now - 30 * DAY).toISOString();
      const acceptance = await fetchAnalyticsAcceptance(supabase, site.id, sinceIso);

      let conversions = 0;
      let daysOfData = Math.min(30, Math.floor((now - new Date(site.created_at).getTime()) / DAY));
      if (primary && source === 'aggregate') {
        // Last 30 report days through today in the site's zone (the aggregate rollups follow the
        // site zone from timezone phase 2; for UTC sites the days are the same as before).
        const today = todayInZone(normalizeTimeZone(site.timezone), new Date(now));
        const { data, error } = await rpc.call(supabase, 'get_aggregate_summary', {
          p_site_id: site.id, p_from: addDays(today, -29), p_to: today,
        });
        if (error) throw new Error(error.message);
        const summary = toAggregateSummary(data);
        conversions = summary.conversionsByGoal.find((g) => g.goalId === primary.id)?.conversions ?? 0;
        daysOfData = summary.daysWithData;
      } else if (primary) {
        const { rows } = await readAllRows((from, to) => supabase
          .from('conversion_events')
          .select('event_name, element_selector')
          .eq('site_id', site.id)
          .gte('created_at', sinceIso)
          .order('created_at').order('id')
          .range(from, to));
        const primaryGoal = { name: primary.name as string, selector: primary.selector };
        conversions = rows.filter((e) => matchesGoal(e, primaryGoal)).length;
      }

      const result = assessPixelReadiness({
        hasPrimaryGoal: !!primary,
        primaryGoalStatus: effectiveGoalStatus(primaryStatus as PrimaryGoalStatus, source),
        primaryConversions30d: conversions,
        acceptanceRate: acceptance,
        adsConnected: !!site.google_ads_customer_id || site.google_ads_enabled === true,
        daysOfData: Number.isFinite(daysOfData) ? daysOfData : 0,
        conversionsAlreadyConsented: source === 'consented',
      });
      if (primary && aggregate && source === 'consented') {
        result.reasons.push('Click goals are only measured after consent, so this uses consented sessions.');
      }
      return { ...result, primaryGoalName: primary?.name ?? null, conversions, acceptanceRate: acceptance, source };
    },
  });

  return {
    data: query.data,
    isLoading: query.isLoading || health.isLoading,
    error: health.error ?? query.error,
    refetch: () => (health.error ? health.refetch() : query.refetch()),
  };
}
