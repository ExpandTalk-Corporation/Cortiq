import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';

export type EcommerceSummary = {
  metrics: {
    totalRevenue: number;
    totalPurchases: number;
    avgOrderValue: number;
    /** Purchases / product views, in percent (2 decimals). */
    conversionRate: number;
    productViews: number;
    addToCarts: number;
    checkouts: number;
  };
  topProducts: {
    id: string;
    name: string | null;
    category: string | null;
    views: number;
    addToCarts: number;
    purchases: number;
    revenue: number;
  }[];
};

/** Ecommerce totals for the global date filter, counted in the database (get_ecommerce_summary): no 1000-row cap. */
export function useEcommerceSummary(siteId: string | null) {
  const { filters, timeZone } = useDashboardFilters();
  return useQuery({
    queryKey: ['ecommerce-summary', siteId, filters.from, filters.to, timeZone],
    queryFn: async (): Promise<EcommerceSummary> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('get_ecommerce_summary', {
        p_site_id: siteId, p_from: filters.from, p_to: filters.to,
      });
      if (error) throw error;
      const r = data ?? {};
      return {
        metrics: {
          totalRevenue: Number(r.revenue ?? 0),
          totalPurchases: Number(r.purchases ?? 0),
          avgOrderValue: Number(r.avg_order_value ?? 0),
          conversionRate: Number(r.conversion_rate ?? 0),
          productViews: Number(r.product_views ?? 0),
          addToCarts: Number(r.add_to_carts ?? 0),
          checkouts: Number(r.checkouts ?? 0),
        },
        topProducts: (r.top_products ?? []).map((p: any) => ({
          id: String(p.id),
          name: p.name ?? null,
          category: p.category ?? null,
          views: Number(p.views ?? 0),
          addToCarts: Number(p.add_to_carts ?? 0),
          purchases: Number(p.purchases ?? 0),
          revenue: Number(p.revenue ?? 0),
        })),
      };
    },
    enabled: !!siteId,
  });
}
