// Who is calling (spec §5.1–5.2). The site always comes from the key, never from input.
import type { DbClient, Permission, Principal, ToolMeta } from './types.ts';

const MIN_KEY = 20;
const MAX_KEY = 200;
const DEFAULT_RATE_LIMIT = 1000;

const PERMISSION_MAP: Record<string, Permission> = {
  'read': 'analytics:read',
  'analytics:read': 'analytics:read',
  'ga4:read': 'ga4:read',
  // Record-level REST endpoints (public-api). create_api_key never grants it: an admin adds it by SQL, per key.
  'records:read': 'records:read',
  // 'sql:execute' is deliberately not mapped until plan 3 adds its guard.
};

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toPermissions(raw: unknown): Set<Permission> {
  const out = new Set<Permission>();
  if (!Array.isArray(raw)) return out;
  for (const v of raw) {
    if (typeof v === 'string' && Object.hasOwn(PERMISSION_MAP, v)) out.add(PERMISSION_MAP[v]);
  }
  return out;
}

export async function authenticate(req: Request, client: DbClient, now: Date = new Date()):
  Promise<{ principal: Principal } | { error: 'unauthorized' | 'auth_unavailable' }> {
  const header = req.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return { error: 'unauthorized' };
  const key = header.slice(7).trim();
  if (key.length < MIN_KEY || key.length > MAX_KEY) return { error: 'unauthorized' };

  let data: unknown;
  try {
    const res = await client.rpc('validate_api_key', { p_key_hash: await sha256Hex(key) });
    if (res.error) return { error: 'auth_unavailable' };
    data = res.data;
  } catch {
    return { error: 'auth_unavailable' };
  }
  const row = Array.isArray(data) ? data[0] : null;
  if (!row || typeof row.api_key_id !== 'string' || typeof row.site_id !== 'string') return { error: 'unauthorized' };
  if (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) return { error: 'unauthorized' };

  const rateLimit = Number.isInteger(row.rate_limit) && row.rate_limit > 0 ? row.rate_limit : DEFAULT_RATE_LIMIT;
  return {
    principal: Object.freeze({
      keyId: row.api_key_id,
      primarySiteId: row.site_id,
      siteIds: Object.freeze([row.site_id]),
      permissions: toPermissions(row.permissions),
      rateLimit,
      expiresAt: row.expires_at ?? null,
    }),
  };
}

export function authorize(principal: Principal, meta: Pick<ToolMeta, 'permission'>, args: Record<string, unknown>):
  { siteId: string } | { error: 'denied_permission' | 'denied_site' } {
  if (!principal.permissions.has(meta.permission)) return { error: 'denied_permission' };
  if (args.site_id !== undefined) {
    if (typeof args.site_id !== 'string' || !principal.siteIds.includes(args.site_id)) return { error: 'denied_site' };
    return { siteId: args.site_id };
  }
  return { siteId: principal.primarySiteId };
}
