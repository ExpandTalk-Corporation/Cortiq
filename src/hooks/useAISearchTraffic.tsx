import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { rangeBounds } from "@/lib/dashboard/filters";
import { readAllRows } from "@/lib/readAllRows";
import { summariseAISearch, type AISearchRow, type AISearchTrafficData } from "@/lib/aiSearchTraffic";

/** `range` is the global dashboard date filter (inclusive YYYY-MM-DD). */
export const useAISearchTraffic = (siteId: string | null, range: { from: string; to: string; tz?: string }) => {
  return useQuery({
    queryKey: ['ai-search-traffic', siteId, range.from, range.to, range.tz],
    queryFn: async (): Promise<AISearchTrafficData & { truncated: boolean }> => {
      if (!siteId) throw new Error('No site ID provided');
      const { start, end } = rangeBounds(range.from, range.to, range.tz);
      const { rows, truncated } = await readAllRows<AISearchRow>((from, to) => supabase
        .from('ai_search_traffic')
        .select('id, session_id, url, ai_platform, landed_at, pages_viewed, session_duration, bounce')
        .eq('site_id', siteId)
        .gte('landed_at', start)
        .lt('landed_at', end)
        .order('landed_at').order('id')
        .range(from, to));
      return { ...summariseAISearch(rows, range.tz), truncated };
    },
    enabled: !!siteId,
  });
};
