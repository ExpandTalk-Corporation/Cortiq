import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import {
  parseCustomerValue,
  type CustomerValueData,
  type CustomerValueSetting,
  type GoalLike,
} from '@/lib/customerValue';

export interface CustomerValueSite {
  setting: CustomerValueSetting;
  goals: GoalLike[];
}

/** The site's average customer value and conversion goals (RLS: owner only). */
export function useCustomerValueSite(siteId: string) {
  return useQuery({
    queryKey: ['customer-value-site', siteId],
    queryFn: async (): Promise<CustomerValueSite> => {
      const { data, error } = await supabase
        .from('sites')
        .select('avg_customer_value, avg_customer_value_currency, conversion_goals')
        .eq('id', siteId)
        .single();
      if (error) throw error;
      const goals = Array.isArray(data?.conversion_goals)
        ? (data.conversion_goals as unknown as GoalLike[]).filter((g) => g && typeof g.name === 'string')
        : [];
      return {
        setting: {
          amount: data?.avg_customer_value == null ? null : Number(data.avg_customer_value),
          currency: data?.avg_customer_value_currency ?? null,
        },
        goals,
      };
    },
    enabled: !!siteId,
  });
}

/** Conversions in the global date range (get_customer_value, SECURITY INVOKER). */
export function useCustomerValue(siteId: string) {
  const { filters } = useDashboardFilters();
  const p_from = filters.from;
  const p_to = filters.to;
  return useQuery({
    queryKey: ['customer-value', siteId, p_from, p_to],
    queryFn: async (): Promise<CustomerValueData> => {
      const { data, error } = await supabase.rpc('get_customer_value', { p_site_id: siteId, p_from, p_to });
      if (error) throw error;
      return parseCustomerValue(data);
    },
    enabled: !!siteId,
  });
}

/** Saves or clears (amount null) the average customer value on the site. */
export function useSaveCustomerValue(siteId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (setting: CustomerValueSetting) => {
      const cleared = setting.amount == null;
      const { error } = await supabase
        .from('sites')
        .update({
          avg_customer_value: cleared ? null : setting.amount,
          avg_customer_value_currency: cleared ? null : setting.currency,
        })
        .eq('id', siteId);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customer-value-site', siteId] }),
  });
}
