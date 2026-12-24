// Output privacy for MCP tools (spec §5.5): paths only, identifying segments masked, generic errors.
import { cleanPath } from '../aggregate.js';
import type { ErrorCode } from './types.ts';

const BASE = 'https://invalid.local';

/** Any stored URL or path → '/path' with no query, fragment or identifying segment. Never throws. */
export function urlPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '/';
  try {
    return cleanPath(new URL(raw.trim(), BASE));
  } catch {
    return '/';
  }
}

/** link_click_counts.link_key ('host/path') → 'host/masked-path', or null when it is not a link target. */
export function linkTarget(key: unknown): string | null {
  if (typeof key !== 'string' || !key.trim()) return null;
  try {
    const u = new URL(`https://${key.trim().replace(/^[a-z]+:\/\//i, '')}`);
    if (!u.hostname) return null;
    return `${u.hostname}${cleanPath(u)}`;
  } catch {
    return null;
  }
}

/** User text → safe LIKE prefix pattern (wildcards escaped, trailing %). */
export function likePrefix(s: string): string {
  return `${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// Stored URLs are absolute; callers often pass a path. A path can only narrow the read ("contains"), so the exact
// check is matchesPrefix() on the rows.
export function urlFilter(prefix: string): string {
  return prefix.startsWith('/') ? `%${likePrefix(prefix)}` : likePrefix(prefix);
}
export function matchesPrefix(raw: unknown, prefix: string): boolean {
  if (typeof raw !== 'string') return false;
  if (!prefix.startsWith('/')) return raw.startsWith(prefix);
  try { return new URL(raw, BASE).pathname.startsWith(prefix); } catch { return false; }
}

// Where a caller gets a key: shown on 401 and on a non-POST request (someone opening the URL in a browser).
export const KEY_HINT = 'Sign in at https://cortiq.se and create a key under Settings → Agent API (MCP), then send it as "Authorization: Bearer <key>".';

export const ERRORS: Record<ErrorCode, { http: number; rpc: number; message: string }> = {
  unauthorized:           { http: 401, rpc: -32001, message: `Invalid or missing API key. ${KEY_HINT}` },
  auth_unavailable:       { http: 503, rpc: -32003, message: 'Authentication temporarily unavailable' },
  rate_limited:           { http: 429, rpc: -32002, message: 'Rate limit exceeded' },
  rate_limit_unavailable: { http: 503, rpc: -32003, message: 'Rate limit temporarily unavailable' },
  denied_permission:      { http: 200, rpc: -32004, message: 'This key lacks the permission for this tool' },
  denied_site:            { http: 200, rpc: -32005, message: 'This key has no access to that site' },
  not_enabled:            { http: 403, rpc: -32006, message: 'MCP is not enabled for this site yet' },
  invalid_input:          { http: 200, rpc: -32602, message: 'Invalid tool arguments' },
  unknown_tool:           { http: 200, rpc: -32602, message: 'Unknown tool' },
  method_not_found:       { http: 200, rpc: -32601, message: 'Method not found' },
  tool_failed:            { http: 200, rpc: -32603, message: 'Tool failed' },
  invalid_json:           { http: 400, rpc: -32700, message: 'Parse error' },
  invalid_request:        { http: 400, rpc: -32600, message: 'Invalid request' },
  payload_too_large:      { http: 413, rpc: -32600, message: 'Request body too large' },
};

// `rpc` -32003 is shared by `auth_unavailable`/`rate_limit_unavailable`, and -32602 by `invalid_input`/`unknown_tool` —
// both pairs are fail-closed infra/caller-input errors that JSON-RPC has no dedicated code for. The JSON-RPC error
// response's own `error.data.code` always carries the `ErrorCode` string (e.g. `"rate_limit_unavailable"`), so a
// caller that needs to tell the two apart reads `data.code`, never the numeric `rpc` field alone.
