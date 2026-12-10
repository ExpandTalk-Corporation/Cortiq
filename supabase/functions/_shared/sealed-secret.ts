// AES-256-GCM sealing for secrets that must be stored in the database but recovered later
// (OAuth refresh tokens, webhook signing secrets, BYOK API keys).
//
// Format: 'v1:' + base64(iv[12] || ciphertext+tag). The purpose string is bound as additional
// authenticated data, so a value sealed for one purpose (say a GSC refresh token) cannot be
// opened as another (a HubSpot secret) even under the same key.
//
// Keys: SECRETS_SEAL_KEY (32 bytes, base64) for every purpose in SECRET_PURPOSES. Google Ads
// refresh tokens keep their own GOOGLE_ADS_TOKEN_KEY (see google-ads-oauth.ts, which uses the
// same primitives), so existing sealed Google Ads tokens stay readable.
//
// Never log a plaintext or a sealed value. No imports and no Deno-only APIs at module level,
// so foundation tests can import this file directly in Node.

export const SEALED_PREFIX = 'v1:';

/** Purposes sealed under SECRETS_SEAL_KEY. Each one is its own AAD. */
export const SECRET_PURPOSES = [
  'gsc-refresh-token',
  'hubspot-webhook-secret',
  'anthropic-api-key',
  'bing-api-key',
  'company-integration-secrets',
] as const;
export type SecretPurpose = (typeof SECRET_PURPOSES)[number] | 'google-ads-refresh-token';

const toB64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aad = (purpose: string) => new TextEncoder().encode(`cortiq-${purpose}-v1`);

export function sealKeyFromEnv(name = 'SECRETS_SEAL_KEY'): string {
  // deno-lint-ignore no-explicit-any
  const env = (globalThis as any).Deno?.env;
  return env?.get(name) ?? '';
}

function rawKey(keyB64: string, keyName: string): Uint8Array<ArrayBuffer> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromB64(keyB64);
  } catch {
    raw = new Uint8Array(0);
  }
  if (raw.length !== 32) throw new Error(`${keyName} must be 32 bytes, base64-encoded`);
  return raw;
}

/** True when the key decodes to 32 bytes. Lets callers skip sealing instead of throwing. */
export function isUsableKey(keyB64: string): boolean {
  try {
    rawKey(keyB64, 'key');
    return true;
  } catch {
    return false;
  }
}

export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(SEALED_PREFIX) && value.length > SEALED_PREFIX.length;
}

export async function sealSecret(
  plain: string,
  purpose: SecretPurpose,
  keyB64: string = sealKeyFromEnv(),
  keyName = 'SECRETS_SEAL_KEY',
): Promise<string> {
  if (!plain) throw new Error('nothing to seal');
  const key = await crypto.subtle.importKey('raw', rawKey(keyB64, keyName), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(purpose) }, key, new TextEncoder().encode(plain)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return SEALED_PREFIX + toB64(out);
}

export async function openSecret(
  sealed: string,
  purpose: SecretPurpose,
  keyB64: string = sealKeyFromEnv(),
  keyName = 'SECRETS_SEAL_KEY',
): Promise<string> {
  if (!isSealed(sealed)) throw new Error('unknown secret format');
  const key = await crypto.subtle.importKey('raw', rawKey(keyB64, keyName), 'AES-GCM', false, ['decrypt']);
  const buf = fromB64(sealed.slice(SEALED_PREFIX.length));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12), additionalData: aad(purpose) }, key, buf.slice(12));
  return new TextDecoder().decode(pt);
}

export interface LazySecret {
  /** The usable plaintext, or null when neither column holds a value. */
  value: string | null;
  /**
   * Set when the value came from the legacy plaintext column and could be sealed: the caller
   * writes it to the sealed column and nulls the plaintext column in the same update.
   */
  upgrade: string | null;
}

/**
 * Lazy migration read. Prefers the sealed value; falls back to the legacy plaintext column and,
 * when the key is usable, returns a freshly sealed copy for the caller to write back. Without a
 * usable key the plaintext still works (nothing breaks before SECRETS_SEAL_KEY is set), it just
 * is not upgraded. A sealed value that cannot be opened throws: that is a key problem, and
 * silently falling back to an old plaintext would hide it.
 */
export async function readLazySecret(
  input: { sealed: unknown; plain: unknown },
  purpose: SecretPurpose,
  keyB64: string = sealKeyFromEnv(),
): Promise<LazySecret> {
  if (isSealed(input.sealed)) return { value: await openSecret(input.sealed, purpose, keyB64), upgrade: null };
  const plain = typeof input.plain === 'string' && input.plain ? input.plain : null;
  if (!plain) return { value: null, upgrade: null };
  if (!isUsableKey(keyB64)) return { value: plain, upgrade: null };
  return { value: plain, upgrade: await sealSecret(plain, purpose, keyB64) };
}
