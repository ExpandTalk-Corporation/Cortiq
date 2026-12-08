// Bing Webmaster Tools API key per site.
//
// Stored sealed in site_secrets.bing_api_key_sealed (service-role-only table, AES-GCM under
// SECRETS_SEAL_KEY, purpose 'bing-api-key'). site_integrations keeps a marker row
// (integration_type 'bing_webmaster', is_active) so the connection shows up without the key.
// Only bing-webmaster-data reads or writes the key, after an owner check; it is never returned.
//
// Lazy migration: keys saved before 20261231000009 sit in plaintext in
// site_integrations.encrypted_credentials (the browser wrote them there). This is the only
// module that reads or writes that column: the first read seals the key into site_secrets and
// nulls the plaintext. The legacy read tolerates the column being gone. Never log the key.

import { readLazySecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const BING_KEY_PURPOSE = 'bing-api-key' as const;
export const BING_INTEGRATION_TYPE = 'bing_webmaster';
export const MAX_BING_KEY_LENGTH = 256;

// deno-lint-ignore no-explicit-any
type Supabase = any;

async function legacyKey(supabase: Supabase, siteId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('site_integrations')
    .select('encrypted_credentials')
    .eq('site_id', siteId)
    .eq('integration_type', BING_INTEGRATION_TYPE)
    .maybeSingle();
  if (error || !data) return null;
  return typeof data.encrypted_credentials === 'string' && data.encrypted_credentials ? data.encrypted_credentials : null;
}

async function clearLegacyKey(supabase: Supabase, siteId: string): Promise<void> {
  try {
    await supabase
      .from('site_integrations')
      .update({ encrypted_credentials: null })
      .eq('site_id', siteId)
      .eq('integration_type', BING_INTEGRATION_TYPE);
  } catch {
    // column already dropped
  }
}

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

/** The site's Bing key, or null. Seals a legacy plaintext key on the way. */
export async function loadBingKey(supabase: Supabase, siteId: string, keyB64: string = sealKeyFromEnv()): Promise<string | null> {
  const { data } = await supabase.from('site_secrets').select('bing_api_key_sealed').eq('site_id', siteId).maybeSingle();
  const sealed = data && !Array.isArray(data) ? data.bing_api_key_sealed : null;
  const plain = sealed ? null : await legacyKey(supabase, siteId);
  const { value, upgrade } = await readLazySecret({ sealed, plain }, BING_KEY_PURPOSE, keyB64);
  if (upgrade) {
    if (await writeSealed(supabase, siteId, upgrade)) await clearLegacyKey(supabase, siteId);
    else console.error('Bing key seal-on-read failed for site', siteId);
  }
  return value;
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
  await clearLegacyKey(supabase, siteId);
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
