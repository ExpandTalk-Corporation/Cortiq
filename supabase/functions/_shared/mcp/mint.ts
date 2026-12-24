// The credential for one request's reads (plan 1b). mcp-server and public-api authenticate the API key with the service
// role, then read customer data only through the client made here: a 60-second token that acts as the key's owner and
// carries `cortiq_site`, which RESTRICTIVE row policies compare with every row (20261231200049). A mistake in ScopedDb
// or a handler therefore cannot reach another site, not even one with the same owner.
//
// The token lives in this call only: never returned, logged, cached or put in an error. No key configured, or any
// failure, means no read; there is no fallback to the service role.
import type { createClient } from '../supabase.ts';
import type { DbClient } from './types.ts';

export const MCP_TOKEN_TTL_S = 60;
export interface McpClaims { sub: string; site: string; keyId: string }
export type MintResult = { client: DbClient } | { error: 'mint_refused' | 'mint_unavailable' };

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const utf8 = (s: string) => new TextEncoder().encode(s);

/** HS256 with the project's JWT secret (Edge secret MCP_JWT_SECRET), which PostgREST verifies. */
export async function signMcpToken(secret: string, claims: McpClaims, now: Date = new Date()): Promise<string> {
  if (!secret || !claims.sub || !claims.site || !claims.keyId) throw new Error('incomplete MCP token claims');
  const iat = Math.floor(now.getTime() / 1000);
  const payload = {
    role: 'authenticated', aud: 'authenticated', iss: 'cortiq-mcp', sub: claims.sub,
    cortiq_site: claims.site, cortiq_principal: claims.keyId, iat, exp: iat + MCP_TOKEN_TTL_S, jti: crypto.randomUUID(),
  };
  const body = `${b64url(utf8(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))}.${b64url(utf8(JSON.stringify(payload)))}`;
  const key = await crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${body}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(body))))}`;
}

export interface MintOptions {
  service: DbClient;
  secret: string | undefined;
  url: string;
  anonKey: string;
  create: typeof createClient;
}

/** A client that can read one site and write nothing, or the reason there is none. */
export async function mintClient(o: MintOptions, keyId: string, siteId: string): Promise<MintResult> {
  if (!o.secret || !o.anonKey) return { error: 'mint_unavailable' };
  try {
    const subject = await o.service.rpc('mcp_mint_subject', { p_key_id: keyId, p_site_id: siteId });
    if (subject.error) return { error: 'mint_unavailable' };
    if (typeof subject.data !== 'string' || !subject.data) return { error: 'mint_refused' };
    const token = await signMcpToken(o.secret, { sub: subject.data, site: siteId, keyId });
    const client = o.create(o.url, o.anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }) as unknown as DbClient;
    // Proof that the database accepts the token and applies the claim before a tool relies on it: no filter, one site.
    const seen = await client.from('sites').select('id').limit(2);
    if (seen.error) return { error: 'mint_unavailable' };
    const rows = (seen.data ?? []) as { id: string }[];
    return rows.length === 1 && rows[0].id === siteId ? { client } : { error: 'mint_refused' };
  } catch {
    return { error: 'mint_unavailable' };
  }
}
