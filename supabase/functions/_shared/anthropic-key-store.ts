// Anthropic BYOK keys (company_secrets).
//
// Stored sealed in company_secrets.anthropic_api_key_sealed (AES-GCM under SECRETS_SEAL_KEY,
// purpose 'anthropic-api-key'), with the last four characters in anthropic_api_key_last4 for the
// settings hint. The key is never returned to a client.
//
// Lazy migration: keys saved before 20261204220002 sit in the plaintext anthropic_api_key
// column. This is the only module that reads or writes it: the first read seals the key and
// nulls the plaintext. The legacy read tolerates the column being gone. Never log the key.

import { isSealed, readLazySecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const ANTHROPIC_KEY_PURPOSE = 'anthropic-api-key' as const;

// deno-lint-ignore no-explicit-any
type Supabase = any;

export interface CompanyAnthropicKey {
  /** The plaintext key for an immediate API call, or null when none is set. */
  key: string | null;
  last4: string | null;
  aiModel: string | null;
}

async function legacyKey(supabase: Supabase, companyId: string): Promise<string | null> {
  const { data, error } = await supabase.from('company_secrets').select('anthropic_api_key').eq('company_id', companyId).maybeSingle();
  if (error || !data) return null;
  return typeof data.anthropic_api_key === 'string' && data.anthropic_api_key ? data.anthropic_api_key : null;
}

export async function loadAnthropicKey(supabase: Supabase, companyId: string, keyB64: string = sealKeyFromEnv()): Promise<CompanyAnthropicKey> {
  const { data } = await supabase
    .from('company_secrets')
    .select('anthropic_api_key_sealed, anthropic_api_key_last4, ai_model')
    .eq('company_id', companyId)
    .maybeSingle();
  const row = data && !Array.isArray(data) ? data : {};
  const sealed = row.anthropic_api_key_sealed ?? null;
  const plain = isSealed(sealed) ? null : await legacyKey(supabase, companyId);
  const { value, upgrade } = await readLazySecret({ sealed, plain }, ANTHROPIC_KEY_PURPOSE, keyB64);
  const last4 = value ? (row.anthropic_api_key_last4 ?? value.slice(-4)) : null;
  if (upgrade && value) {
    const { error } = await supabase
      .from('company_secrets')
      .update({ anthropic_api_key_sealed: upgrade, anthropic_api_key_last4: value.slice(-4), anthropic_api_key: null })
      .eq('company_id', companyId);
    if (error) console.error('Anthropic key seal-on-read failed for company', companyId);
  }
  return { key: value, last4, aiModel: row.ai_model ?? null };
}

/** Seals and stores a key; throws when SECRETS_SEAL_KEY is missing or the write fails. */
export async function storeAnthropicKey(supabase: Supabase, companyId: string, key: string, keyB64: string = sealKeyFromEnv()): Promise<void> {
  const sealed = await sealSecret(key, ANTHROPIC_KEY_PURPOSE, keyB64);
  const { error } = await supabase.from('company_secrets').upsert(
    { company_id: companyId, anthropic_api_key_sealed: sealed, anthropic_api_key_last4: key.slice(-4), updated_at: new Date().toISOString() },
    { onConflict: 'company_id' },
  );
  if (error) throw new Error('Could not save key');
  await clearLegacyKey(supabase, companyId);
}

export async function removeAnthropicKey(supabase: Supabase, companyId: string): Promise<void> {
  const { error } = await supabase
    .from('company_secrets')
    .update({ anthropic_api_key_sealed: null, anthropic_api_key_last4: null, updated_at: new Date().toISOString() })
    .eq('company_id', companyId);
  if (error) throw new Error('Could not remove key');
  await clearLegacyKey(supabase, companyId);
}

async function clearLegacyKey(supabase: Supabase, companyId: string): Promise<void> {
  try {
    await supabase.from('company_secrets').update({ anthropic_api_key: null }).eq('company_id', companyId);
  } catch {
    // column already dropped
  }
}
