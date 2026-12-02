import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { parseAdminOverview, type AdminOverview } from '@/lib/jurisdictionAdmin';

/** True only for platform admins; any error counts as not admin, so the view stays hidden. */
export function useIsPlatformAdmin() {
  return useQuery({
    queryKey: ['is-platform-admin'],
    staleTime: 10 * 60 * 1000,
    queryFn: async (): Promise<boolean> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('is_platform_admin');
      return !error && data === true;
    },
  });
}

/** Shadow totals across all sites and the test-site list. The RPC refuses non-admins (42501). */
export function useJurisdictionAdminOverview(enabled: boolean, days = 30) {
  return useQuery({
    queryKey: ['jurisdiction-admin-overview', days],
    enabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<AdminOverview> => {
      const { data, error } = await (supabase as any).rpc('get_jurisdiction_admin_overview', { p_days: days });
      if (error) throw new Error(error.message);
      return parseAdminOverview(data);
    },
  });
}
