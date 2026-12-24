import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { rangeBounds } from "@/lib/dashboard/filters";
import { readAllRows } from "@/lib/readAllRows";
import { computeZeroClickRisk, type CrawlRow, type ZeroClickRiskData } from "@/lib/zeroClickRisk";

export type { ZeroClickRiskPage, ZeroClickRiskData } from "@/lib/zeroClickRisk";

/** `range` is the global dashboard date filter (inclusive YYYY-MM-DD). */
export const useZeroClickRisk = (siteId: string | null, range: { from: string; to: string; tz?: string }) => {
  return useQuery({
    queryKey: ['zero-click-risk', siteId, range.from, range.to, range.tz],
    queryFn: async (): Promise<ZeroClickRiskData & { truncated: boolean }> => {
      if (!siteId) throw new Error('No site ID');
      const { start, end } = rangeBounds(range.from, range.to, range.tz);
      const { rows, truncated } = await readAllRows<CrawlRow>((from, to) => supabase
        .from('ai_bot_traffic')
        .select('url, bot_name, bot_type, request_type, detected_at')
        .eq('site_id', siteId)
        .gte('detected_at', start)
        .lt('detected_at', end)
        .order('detected_at').order('id')
        .range(from, to));
      return { ...computeZeroClickRisk(rows, range), truncated };
    },
    enabled: !!siteId,
  });
};
