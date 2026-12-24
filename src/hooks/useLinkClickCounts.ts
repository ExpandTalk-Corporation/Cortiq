import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { loadErrorText } from '@/lib/loadError';
import { readAllRows } from '@/lib/readAllRows';

export interface LinkClickRow {
  page_path: string;
  link_kind: 'link' | 'button';
  link_key: string;
  link_label: string | null;
  total_clicks: number;
  desktop_clicks: number;
  mobile_clicks: number;
  tablet_clicks: number;
}

interface CountRow {
  page_path: string; link_kind: string; link_key: string; link_label: string | null;
  device_type: string | null; click_count: number | null;
}

/** Per-link click tallies for an inclusive 'YYYY-MM-DD' range (the dashboard's global filter). */
export function useLinkClickCounts(siteId: string | null, from: string, to: string) {
  const query = useQuery({
    queryKey: ['link-click-counts', siteId, from, to],
    enabled: !!siteId,
    queryFn: async () => {
      const { rows, truncated } = await readAllRows<CountRow>((a, b) => supabase
        .from('link_click_counts')
        .select('page_path, link_kind, link_key, link_label, device_type, click_count')
        .eq('site_id', siteId!)
        .gte('day', from)
        .lte('day', to)
        .order('day').order('id')
        .range(a, b));

      const map = new Map<string, LinkClickRow>();
      for (const r of rows) {
        const key = `${r.page_path} ${r.link_kind} ${r.link_key}`;
        let row = map.get(key);
        if (!row) {
          row = {
            page_path: r.page_path, link_kind: r.link_kind as LinkClickRow['link_kind'], link_key: r.link_key,
            link_label: r.link_label, total_clicks: 0, desktop_clicks: 0, mobile_clicks: 0, tablet_clicks: 0,
          };
          map.set(key, row);
        }
        const c = r.click_count || 0;
        row.total_clicks += c;
        if (r.device_type === 'mobile') row.mobile_clicks += c;
        else if (r.device_type === 'tablet') row.tablet_clicks += c;
        else row.desktop_clicks += c;
      }
      return { rows: [...map.values()].sort((a, b) => b.total_clicks - a.total_clicks), truncated };
    },
  });

  return {
    rows: query.data?.rows ?? [],
    truncated: query.data?.truncated ?? false,
    loading: query.isFetching,
    error: query.error ? loadErrorText(query.error) : null,
    reload: query.refetch,
  };
}
