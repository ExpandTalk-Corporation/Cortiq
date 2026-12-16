// HubSpot webhook signing secret per site.
//
// Stored sealed in site_secrets.hubspot_webhook_secret_sealed (service-role-only table, AES-GCM
// under SECRETS_SEAL_KEY, purpose 'hubspot-webhook-secret'), so plain reads of `sites` never
// carry it. The secret is write-only from the browser: the wizard sends it to
// hubspot-lead-webhook (_configure) and it is never returned. Never log the secret.

import { isSealed, openSecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const HUBSPOT_SECRET_PURPOSE = 'hubspot-webhook-secret' as const;
export const MAX_HUBSPOT_SECRET_LENGTH = 512;

// deno-lint-ignore no-explicit-any
type Supabase = any;

/** The site's webhook secret, or null when none is configured. */
export async function loadHubSpotSecret(supabase: Supabase, siteId: string, keyB64: string = sealKeyFromEnv()): Promise<string | null> {
  const { data } = await supabase.from('site_secrets').select('hubspot_webhook_secret_sealed').eq('site_id', siteId).maybeSingle();
  const sealed = data && !Array.isArray(data) ? data.hubspot_webhook_secret_sealed : null;
  return isSealed(sealed) ? await openSecret(sealed, HUBSPOT_SECRET_PURPOSE, keyB64) : null;
}

/** Seals and stores a new secret; throws when SECRETS_SEAL_KEY is missing or the write fails. */
export async function storeHubSpotSecret(supabase: Supabase, siteId: string, secret: string, keyB64: string = sealKeyFromEnv()): Promise<void> {
  const sealed = await sealSecret(secret, HUBSPOT_SECRET_PURPOSE, keyB64);
  const { error } = await supabase
    .from('site_secrets')
    .upsert({ site_id: siteId, hubspot_webhook_secret_sealed: sealed, updated_at: new Date().toISOString() }, { onConflict: 'site_id' });
  if (error) throw new Error('Could not store the webhook secret');
}
