// Authorize a signed-in user's access to one site before an Edge Function reads
// or writes data for it with the service role, calls an external API or sends email.
//
// verify_jwt=true alone protects nothing: the frontend's publishable key is the legacy anon
// JWT, so anyone holding it passes the gateway. Every dashboard function must therefore
//   1. validate the caller's own session (auth.getUser on the bearer token) → 401, and
//   2. look the site up with a client that carries the caller's JWT, so RLS on `sites`
//      (owner, or organization member) decides → lookup error 503, no row 403,
// before any service-role work. Never trust a siteId from the body alone.
// tests/foundation/site-access.test.mjs lists the functions that must call this helper.
// deno-lint-ignore-file no-explicit-any
import { createClient } from './supabase.ts';

export type AccessDenied = { ok: false; status: 400 | 401 | 403 | 503; error: string };
export type UserAuth = { ok: true; userId: string; email: string | null } | AccessDenied;
export type SiteAccess = UserAuth;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A client that acts as the caller: anon key + the caller's Authorization header, so RLS applies. */
export function userClientFor(req: Request): any {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
  );
}

/** The caller must hold a valid user session (the anon key alone is not a user). */
export async function requireUser(userClient: any, authorization: string | null): Promise<UserAuth> {
  if (!authorization?.startsWith('Bearer ')) return { ok: false, status: 401, error: 'Unauthorized' };
  const token = authorization.slice('Bearer '.length);
  const { data: { user } = { user: null }, error: authError } = await userClient.auth.getUser(token);
  if (authError || !user?.id) return { ok: false, status: 401, error: 'Unauthorized' };
  return { ok: true, userId: user.id, email: typeof user.email === 'string' ? user.email : null };
}

export async function requireSiteAccess(
  userClient: any,
  authorization: string | null,
  siteId: unknown,
): Promise<SiteAccess> {
  const auth = await requireUser(userClient, authorization);
  if (!auth.ok) return auth;

  if (typeof siteId !== 'string' || !UUID.test(siteId)) {
    return { ok: false, status: 400, error: 'Invalid siteId' };
  }

  const { data: site, error } = await userClient.from('sites').select('id').eq('id', siteId).maybeSingle();
  if (error) return { ok: false, status: 503, error: 'Unable to verify site access' };
  if (!site) return { ok: false, status: 403, error: 'Site not found or access denied' };

  return auth;
}

/** requireSiteAccess for a request: builds the caller-scoped client from the request itself. */
export function requireSiteAccessForRequest(req: Request, siteId: unknown): Promise<SiteAccess> {
  return requireSiteAccess(userClientFor(req), req.headers.get('Authorization'), siteId);
}

/** requireUser for a request. */
export function requireUserForRequest(req: Request): Promise<UserAuth> {
  return requireUser(userClientFor(req), req.headers.get('Authorization'));
}

export function accessDeniedResponse(denied: AccessDenied, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: denied.error }), {
    status: denied.status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/**
 * Like requireSiteAccess, but only for people who manage the site: its owner (sites.user_id)
 * or an owner/admin of its organization. Org members and viewers get 403. Used where a call
 * writes data or spends quota on the site's behalf.
 */
export async function requireSiteManager(
  userClient: any,
  authorization: string | null,
  siteId: unknown,
): Promise<SiteAccess> {
  const access = await requireSiteAccess(userClient, authorization, siteId);
  if (!access.ok) return access;

  const { data: site, error } = await userClient
    .from('sites').select('user_id, organization_id').eq('id', siteId).maybeSingle();
  if (error || !site) return { ok: false, status: 403, error: 'Forbidden' };
  if (site.user_id === access.userId) return access;
  if (site.organization_id) {
    const { data: isAdmin, error: rpcError } = await userClient.rpc('is_org_admin', { org_id: site.organization_id });
    if (!rpcError && isAdmin === true) return access;
  }
  return { ok: false, status: 403, error: 'Forbidden' };
}

/** Signed-in platform admin (user_roles 'admin', read through the caller's own RLS). */
export async function requirePlatformAdmin(userClient: any, authorization: string | null): Promise<SiteAccess> {
  if (!authorization?.startsWith('Bearer ')) return { ok: false, status: 401, error: 'Unauthorized' };
  const token = authorization.slice('Bearer '.length);
  const { data: { user } = { user: null }, error: authError } = await userClient.auth.getUser(token);
  if (authError || !user) return { ok: false, status: 401, error: 'Unauthorized' };

  const { data: role, error } = await userClient
    .from('user_roles').select('role').eq('user_id', user.id).eq('role', 'admin').maybeSingle();
  if (error || !role) return { ok: false, status: 403, error: 'Forbidden' };
  return { ok: true, userId: user.id };
}
