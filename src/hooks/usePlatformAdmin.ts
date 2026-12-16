import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

/**
 * Whether the signed-in user has the platform 'admin' role (user_roles, readable for one's own
 * rows). Only hides admin-only controls; the Edge Functions check the role themselves.
 */
export function usePlatformAdmin(): boolean {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ['platform-admin', user?.id],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user!.id)
        .eq('role', 'admin')
        .maybeSingle();
      if (error) return false;
      return !!data;
    },
  });
  return data === true;
}
