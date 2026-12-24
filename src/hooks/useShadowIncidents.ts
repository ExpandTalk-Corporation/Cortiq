import { useQuery } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import type { Headline, Support } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';

export interface ShadowIncident {
  id: string; day_from: string; day_to: string; status: 'open' | 'resolved'; headline_cause: Headline; headline_support: Support;
  measurement_anomalies: { series: string; kind: string; observed: number; expected: { median: number } }[];
}

/** Incidents of the detector. During shadow mode RLS returns rows to platform admins only. */
export function useShadowIncidents(siteId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['shadow-incidents', siteId],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<ShadowIncident[]> => {
      // The tables are newer than the generated types.
      const { data, error } = await (supabase as unknown as SupabaseClient)
        .from('measurement_incidents')
        .select('id, day_from, day_to, status, headline_cause, headline_support, measurement_anomalies(series, kind, observed, expected)')
        .eq('site_id', siteId).order('day_to', { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as unknown as ShadowIncident[];
    },
  });
}
