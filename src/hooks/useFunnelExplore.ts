import { useMutation } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { cleanSteps, exploreRange, type FunnelReport, type FunnelStep } from '@/lib/funnelSteps';

/** Runs an unsaved definition against raw session events (explore_funnel, at most 31 days, statement timeout). */
export function useFunnelExplore(siteId: string | null) {
  return useMutation({
    mutationFn: async (v: { steps: FunnelStep[]; from: string; to: string }) => {
      const range = exploreRange(v.from, v.to);
      // The server normalizes paths the same way (funnel_steps_normalize); cleaning here keeps the request honest.
      const { data, error } = await (supabase as any).rpc('explore_funnel', {
        p_site_id: siteId, p_steps: cleanSteps(v.steps), p_from: range.from, p_to: range.to,
      });
      if (error) throw error;
      return { report: data as FunnelReport, clipped: range.clipped };
    },
  });
}
