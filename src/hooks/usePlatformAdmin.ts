import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/**
 * Whether the signed-in user is a platform admin (user_roles 'admin'), i.e. the person who
 * runs this CortIQ instance. Used to show instance setup details customers cannot act on.
 */
export function usePlatformAdmin() {
  return useQuery({
    queryKey: ['platform-admin'],
    queryFn: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return false;
      const { data, error } = await supabase.rpc('has_role', { _user_id: user.id, _role: 'admin' });
      if (error) return false;
      return data === true;
    },
    staleTime: 10 * 60 * 1000,
  });
}
