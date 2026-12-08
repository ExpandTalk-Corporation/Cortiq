// HubSpot webhook signing secret per site.
//
// Stored sealed in site_secrets.hubspot_webhook_secret_sealed (service-role-only table, AES-GCM
// under SECRETS_SEAL_KEY, purpose 'hubspot-webhook-secret'), so plain reads of `sites` never
// carry it. The secret is write-only from the browser: the wizard sends it to
// hubspot-lead-webhook (_configure) and it is never returned.
//
// Lazy migration: sites set up before 20261231000004 still hold sites.hubspot_webhook_secret in
// plaintext. This is the only module that reads or writes that column: the first webhook seals
// it into site_secrets and nulls the plaintext. The legacy reads tolerate the column being gone.
// Never log the secret.

import { readLazySecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const HUBSPOT_SECRET_PURPOSE = 'hubspot-webhook-secret' as const;
export const MAX_HUBSPOT_SECRET_LENGTH = 512;

// deno-lint-ignore no-explicit-any
type Supabase = any;

async function legacySecret(supabase: Supabase, siteId: string): Promise<string | null> {
  const { data, error } = await supabase.from('sites').select('hubspot_webhook_secret').eq('id', siteId).maybeSingle();
  if (error || !data) return null;
  return typeof data.hubspot_webhook_secret === 'string' && data.hubspot_webhook_secret ? data.hubspot_webhook_secret : null;
}

async function clearLegacySecret(supabase: Supabase, siteId: string): Promise<void> {
  try {
    await supabase.from('sites').update({ hubspot_webhook_secret: null }).eq('id', siteId);
  } catch {
    // column already dropped
  }
}

async function writeSealed(supabase: Supabase, siteId: string, sealed: string): Promise<boolean> {
  const { error } = await supabase
    .from('site_secrets')
    .upsert({ site_id: siteId, hubspot_webhook_secret_sealed: sealed, updated_at: new Date().toISOString() }, { onConflict: 'site_id' });
  return !error;
}

/** The site's webhook secret, or null when none is configured. Seals a legacy plaintext one on the way. */
export async function loadHubSpotSecret(supabase: Supabase, siteId: string, keyB64: string = sealKeyFromEnv()): Promise<string | null> {
  const { data } = await supabase.from('site_secrets').select('hubspot_webhook_secret_sealed').eq('site_id', siteId).maybeSingle();
  const sealed = data && !Array.isArray(data) ? data.hubspot_webhook_secret_sealed : null;
  const plain = sealed ? null : await legacySecret(supabase, siteId);
  const { value, upgrade } = await readLazySecret({ sealed, plain }, HUBSPOT_SECRET_PURPOSE, keyB64);
  if (upgrade) {
    if (await writeSealed(supabase, siteId, upgrade)) await clearLegacySecret(supabase, siteId);
    else console.error('HubSpot secret seal-on-read failed for site', siteId);
  }
  return value;
}

/** Seals and stores a new secret; throws when SECRETS_SEAL_KEY is missing or the write fails. */
export async function storeHubSpotSecret(supabase: Supabase, siteId: string, secret: string, keyB64: string = sealKeyFromEnv()): Promise<void> {
  const sealed = await sealSecret(secret, HUBSPOT_SECRET_PURPOSE, keyB64);
  if (!(await writeSealed(supabase, siteId, sealed))) throw new Error('Could not store the webhook secret');
  await clearLegacySecret(supabase, siteId);
}
