// Search Console OAuth tokens (site_google_credentials).
//
// The refresh token is stored sealed (refresh_token_sealed, AES-GCM under SECRETS_SEAL_KEY,
// purpose 'gsc-refresh-token'). Access tokens are not stored at all: gsc-sync mints one per run
// from the refresh token and keeps it in memory.
//
// Lazy migration: rows written before 20261231200004 still hold the plaintext refresh_token (and
// an access_token). This is the only module that reads or writes those legacy columns. Reading a
// legacy row seals the token, writes it back and nulls both plaintext columns. The legacy reads
// tolerate the columns being gone, so this module keeps working after the final drop migration.
// Never log a token.

import { isSealed, readLazySecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const GSC_TOKEN_PURPOSE = 'gsc-refresh-token' as const;

// deno-lint-ignore no-explicit-any
type Supabase = any;

export function sealGscRefreshToken(token: string, keyB64: string = sealKeyFromEnv()): Promise<string> {
  return sealSecret(token, GSC_TOKEN_PURPOSE, keyB64);
}

async function legacyRefreshToken(supabase: Supabase, id: string): Promise<string | null> {
  const { data, error } = await supabase.from('site_google_credentials').select('refresh_token').eq('id', id).maybeSingle();
  if (error || !data) return null; // column dropped, or no row
  return typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null;
}

/** Best effort: clear the plaintext columns of the matched rows. A no-op once they are dropped. */
export async function clearLegacyGscTokens(supabase: Supabase, column: 'id' | 'site_id', value: string): Promise<void> {
  try {
    await supabase.from('site_google_credentials').update({ refresh_token: null, access_token: null }).eq(column, value);
  } catch {
    // columns already dropped
  }
}

/**
 * The plaintext refresh token for a credential row, for an immediate call to Google. A legacy
 * row is sealed on the way (when SECRETS_SEAL_KEY is set). Returns null when the row has no token.
 */
export async function gscRefreshToken(
  supabase: Supabase,
  credential: { id: string; refresh_token_sealed?: string | null },
  keyB64: string = sealKeyFromEnv(),
): Promise<string | null> {
  const plain = isSealed(credential.refresh_token_sealed) ? null : await legacyRefreshToken(supabase, credential.id);
  const { value, upgrade } = await readLazySecret({ sealed: credential.refresh_token_sealed, plain }, GSC_TOKEN_PURPOSE, keyB64);
  if (upgrade) {
    const { error } = await supabase
      .from('site_google_credentials')
      .update({ refresh_token_sealed: upgrade, refresh_token: null, access_token: null })
      .eq('id', credential.id);
    if (error) console.error('GSC token seal-on-read failed for credential', credential.id);
    else credential.refresh_token_sealed = upgrade;
  }
  return value;
}

/**
 * The sealed refresh token of a credential row, sealing a legacy plaintext one first. Used to
 * copy a connection to another site without ever handling the plaintext outside this module.
 */
export async function sealedGscRefreshToken(
  supabase: Supabase,
  credential: { id: string; refresh_token_sealed?: string | null },
  keyB64: string = sealKeyFromEnv(),
): Promise<string | null> {
  if (isSealed(credential.refresh_token_sealed)) return credential.refresh_token_sealed;
  const plain = await legacyRefreshToken(supabase, credential.id);
  if (!plain) return null;
  const sealed = await sealGscRefreshToken(plain, keyB64);
  const { error } = await supabase
    .from('site_google_credentials')
    .update({ refresh_token_sealed: sealed, refresh_token: null, access_token: null })
    .eq('id', credential.id);
  if (error) console.error('GSC token seal-on-read failed for credential', credential.id);
  return sealed;
}
