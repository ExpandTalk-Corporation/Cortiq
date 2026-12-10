// Search Console OAuth tokens (site_google_credentials).
//
// The refresh token is stored sealed (refresh_token_sealed, AES-GCM under SECRETS_SEAL_KEY,
// purpose 'gsc-refresh-token'). Access tokens are not stored at all: gsc-sync mints one per run
// from the refresh token and keeps it in memory. Never log a token.

import { isSealed, openSecret, sealSecret, sealKeyFromEnv } from './sealed-secret.ts';

export const GSC_TOKEN_PURPOSE = 'gsc-refresh-token' as const;

export function sealGscRefreshToken(token: string, keyB64: string = sealKeyFromEnv()): Promise<string> {
  return sealSecret(token, GSC_TOKEN_PURPOSE, keyB64);
}

/**
 * The plaintext refresh token for a credential row, for an immediate call to Google. Returns null
 * when the row has no token; a sealed token that cannot be opened throws (a key problem).
 */
export async function gscRefreshToken(
  credential: { refresh_token_sealed?: string | null },
  keyB64: string = sealKeyFromEnv(),
): Promise<string | null> {
  return isSealed(credential.refresh_token_sealed)
    ? await openSecret(credential.refresh_token_sealed, GSC_TOKEN_PURPOSE, keyB64)
    : null;
}

/** The sealed refresh token of a credential row, or null. Copies a connection without opening it. */
export function sealedGscRefreshToken(credential: { refresh_token_sealed?: string | null }): string | null {
  return isSealed(credential.refresh_token_sealed) ? credential.refresh_token_sealed : null;
}
