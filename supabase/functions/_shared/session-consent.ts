import type { SupabaseClient } from './supabase.ts';
import { readSessionConsentRow } from './external-consent.ts';

// Never filter expired/denied rows before selecting the latest decision: doing so
// could resurrect an older grant after withdrawal. A profile flag is not consent.
export async function getSessionConsent(client: SupabaseClient, siteId: string, sessionId: string) {
  const { data, error } = await readSessionConsentRow(client, siteId, sessionId);
  if (error) throw new Error('Unable to verify session consent');
  const active = data?.consent_given === true &&
    typeof data.expires_at === 'string' && Date.parse(data.expires_at) > Date.now();
  return {
    analytics: active && data?.consent_types?.analytics === true,
    marketing: active && data?.consent_types?.marketing === true,
    preferences: active && data?.consent_types?.preferences === true,
  };
}
