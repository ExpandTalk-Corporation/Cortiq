// Bing Webmaster Tools API key per site.
//
// Stored sealed in site_secrets.bing_api_key_sealed (service-role-only table, AES-GCM under
// SECRETS_SEAL_KEY, purpose 'bing-api-key'). site_integrations keeps a marker row
// (integration_type 'bing_webmaster', is_active) so the connection shows up without the key.
// Only bing-webmaster-data reads or writes the key, after an owner check; it is never returned.
// Never log the key.

import { isSealed, openSecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const BING_KEY_PURPOSE = 'bing-api-key' as const;
export const BING_INTEGRATION_TYPE = 'bing_webmaster';
export const MAX_BING_KEY_LENGTH = 256;

// deno-lint-ignore no-explicit-any
type Supabase = any;

async function writeSealed(supabase: Supabase, siteId: string, sealed: string | null): Promise<boolean> {
  const { error } = await supabase
    .from('site_secrets')
    .upsert({ site_id: siteId, bing_api_key_sealed: sealed, updated_at: new Date().toISOString() }, { onConflict: 'site_id' });
  return !error;
}

/** True when the site has an active Bing connection (marker row). Reads no secret. */
export async function bingConnected(supabase: Supabase, siteId: string): Promise<boolean> {
  const { data } = await supabase
    .from('site_integrations')
    .select('is_active')
    .eq('site_id', siteId)
    .eq('integration_type', BING_INTEGRATION_TYPE)
    .maybeSingle();
  return !!(data && !Array.isArray(data) && data.is_active);
}

/** The site's Bing key, or null. */
export async function loadBingKey(supabase: Supabase, siteId: string, keyB64: string = sealKeyFromEnv()): Promise<string | null> {
  const { data } = await supabase.from('site_secrets').select('bing_api_key_sealed').eq('site_id', siteId).maybeSingle();
  const sealed = data && !Array.isArray(data) ? data.bing_api_key_sealed : null;
  return isSealed(sealed) ? await openSecret(sealed, BING_KEY_PURPOSE, keyB64) : null;
}

/** Seals and stores a key and marks the integration active; throws when the key or a write fails. */
export async function storeBingKey(supabase: Supabase, siteId: string, apiKey: string, keyB64: string = sealKeyFromEnv()): Promise<void> {
  const sealed = await sealSecret(apiKey, BING_KEY_PURPOSE, keyB64);
  if (!(await writeSealed(supabase, siteId, sealed))) throw new Error('Could not store the Bing key');
  const { error } = await supabase
    .from('site_integrations')
    .upsert(
      { site_id: siteId, integration_type: BING_INTEGRATION_TYPE, is_active: true },
      { onConflict: 'site_id,integration_type' },
    );
  if (error) throw new Error('Could not mark the Bing integration active');
}

/** Removes the key and the marker row. */
export async function removeBingKey(supabase: Supabase, siteId: string): Promise<void> {
  if (!(await writeSealed(supabase, siteId, null))) throw new Error('Could not remove the Bing key');
  const { error } = await supabase
    .from('site_integrations')
    .delete()
    .eq('site_id', siteId)
    .eq('integration_type', BING_INTEGRATION_TYPE);
  if (error) throw new Error('Could not remove the Bing integration');
}
