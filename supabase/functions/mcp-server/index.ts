// MCP transport (JSON-RPC over HTTP). Auth, scope, rate limit and audit live in _shared/mcp/.
import { createClient } from '../_shared/supabase.ts';
import { authenticate } from '../_shared/mcp/principal.ts';
import { consumeRateLimit } from '../_shared/mcp/rate-limit.ts';
import { callTool } from '../_shared/mcp/pipeline.ts';
import { listTools } from '../_shared/mcp/registry.ts';
import { mintClient } from '../_shared/mcp/mint.ts';
import { ERRORS, KEY_HINT } from '../_shared/mcp/privacy.ts';
import type { ErrorCode } from '../_shared/mcp/types.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, mcp-session-id', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  // F2 (task-10-fixes-r1.md): every response, including errors and OPTIONS, carries these.
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
};
const PROTOCOL = '2024-11-05';                                           // today's value — a copy-paste must not change it
const SERVER_VERSION = '1.0.0';                                          // today's value
const MAX_BODY_BYTES = 64 * 1024;                                        // F5 (task-10-fixes-r1.md)

// F4 (task-10-fixes-r1.md): log_api_usage's p_endpoint must come from this fixed set, never the raw,
// unvalidated method string — 'other' for anything the transport does not itself handle.
const KNOWN_METHODS = ['initialize', 'ping', 'tools/list', 'tools/call', 'notifications/initialized'];
function endpointFor(method: string): string {
  return `/mcp-server/${KNOWN_METHODS.includes(method) ? method : 'other'}`;
}

function reply(id: unknown, result: unknown, status = 200) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
function error(id: unknown, code: ErrorCode, message?: string) {
  const e = ERRORS[code];
  // F3 (task-10-fixes-r1.md): error.data.code always carries the ErrorCode string, so a caller can tell
  // apart the rpc codes two code pairs share (-32003, -32602) — privacy.ts documents this; this emits it.
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code: e.rpc, message: message ?? e.message, data: { code } } }),
    { status: e.http, headers: { ...CORS, 'content-type': 'application/json' } });
}
function allowlisted(siteId: string): boolean {
  const raw = Deno.env.get('MCP_SITE_ALLOWLIST');
  if (raw === undefined) return false;                     // fail closed: unset = nobody (spec §11 item 2)
  // I3 (final-fixes.md): no wildcard — only explicit site ids allow. Opening MCP to a customer means adding
  // that customer's site ids (runbook step 10), never a one-character switch.
  return raw.split(',').map((s) => s.trim()).filter((s) => s !== '' && s !== '*').includes(siteId);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return error(null, 'invalid_request', `This is an MCP endpoint: send JSON-RPC 2.0 over POST. ${KEY_HINT}`);
  // F5 (task-10-fixes-r1.md): reject an oversized body before doing any auth/DB work when the client
  // declares its size; the actual-length check below (after reading) is the backstop when it does not.
  const contentLength = req.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > MAX_BODY_BYTES) return error(null, 'payload_too_large');
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  // Key check, rate limit, audit and usage log only. Tools read through a per-call client (_shared/mcp/mint.ts).
  const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
  const started = Date.now();
  try {
    const auth = await authenticate(req, service);
    if ('error' in auth) return error(null, auth.error);
    const principal = auth.principal;
    if (!allowlisted(principal.primarySiteId)) return error(null, 'not_enabled');

    let bodyText: string;
    try { bodyText = await req.text(); } catch { return error(null, 'invalid_json'); }
    // M3 (final-fixes.md): count UTF-8 bytes, not UTF-16 code units.
    if (new TextEncoder().encode(bodyText).length > MAX_BODY_BYTES) return error(null, 'payload_too_large');
    let msg: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
    try { msg = JSON.parse(bodyText); } catch { return error(null, 'invalid_json'); }
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return error(null, 'invalid_request');
    const id = msg.id;

    let res: Response;
    if (msg.method === 'tools/call') {
      const mint = (siteId: string) => mintClient({ service, secret: Deno.env.get('MCP_JWT_SECRET'), url,
        anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '', create: createClient }, principal.keyId, siteId);
      const out = await callTool({ service, mint, principal }, msg.params?.name, msg.params?.arguments);
      // M2: over the limit nothing more is written (callTool keeps one audit row per key and hour).
      if (!out.ok && out.code === 'rate_limited') return error(id, out.code);
      res = out.ok
        ? reply(id, { content: [{ type: 'text', text: JSON.stringify(out.result) }] })
        : error(id, out.code, out.message);
    } else {
      // M2: every other method is charged one unit too, method_not_found included, so the usage log below is
      // bounded by the key's hourly limit.
      const rate = await consumeRateLimit(service, principal.keyId, 1, principal.rateLimit);
      if (rate !== 'ok') return error(id, rate);
      if (msg.method === 'initialize') res = reply(id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'cortiq-analytics', version: SERVER_VERSION } });
      else if (msg.method === 'tools/list') res = reply(id, { tools: listTools(principal).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema })) });
      else if (msg.method === 'notifications/initialized') res = new Response(null, { status: 202, headers: CORS });
      else if (msg.method === 'ping') res = reply(id, {});
      else res = error(id, 'method_not_found');
    }

    // Existing per-request usage log (shared with sentrisk-api); never blocks the reply. M8: no IP is stored.
    const usage = service.rpc('log_api_usage', { p_api_key_id: principal.keyId, p_endpoint: endpointFor(msg.method), p_method: 'POST',
      p_status_code: res.status, p_response_time_ms: Date.now() - started,
      p_request_ip: null, p_user_agent: req.headers.get('user-agent') ?? '' });
    (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(Promise.resolve(usage).catch(() => {}));
    return res;
  } catch (err) {
    console.error('mcp-server failed', err instanceof Error ? err.message : 'unknown');
    return error(null, 'tool_failed');
  }
});
