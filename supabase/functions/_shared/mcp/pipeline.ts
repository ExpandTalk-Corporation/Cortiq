// One path for every tools/call (spec §5.1): charge 1 unit → tool → authorize → charge the rest → input → handler →
// small-count suppression → audit. M2 (runbook step 10): the first unit is charged before lookup and authorize, so unknown tools and denied
// calls count against the key's hourly limit and every audit row they write is bounded by it.
//
// Two database clients (plan 1b). `service` (service role) does only what no customer session can: consumeRateLimit
// and recordToolCall here, validate_api_key, mcp_mint_subject and log_api_usage in mcp-server. Everything a tool reads
// goes through the client `mint` returns, which the database limits to the authorized site and to reading.
import { authorize } from './principal.ts';
import { consumeRateLimit } from './rate-limit.ts';
import { recordToolCall, type AuditOutcome } from './audit.ts';
import { validateInput } from './input.ts';
import { getTool } from './registry.ts';
import { scopedDb } from './scoped-db.ts';
import { ERRORS } from './privacy.ts';
import { suppressSmallCounts } from './small-counts.ts';
import { ToolError } from './errors.ts';
import { markPartial } from './tools/common.ts';
import { DEFAULT_TIME_ZONE, siteTimeZone } from '../site-time.ts';
import type { MintResult } from './mint.ts';
import type { AuditDetail, DbClient, ErrorCode, Principal, ToolServices } from './types.ts';

type Deps = { service: DbClient; mint: (siteId: string) => Promise<MintResult>; principal: Principal; now?: Date; timeoutMs?: number;
              services?: (siteId: string) => ToolServices; lookup?: typeof getTool;
              suppress?: typeof suppressSmallCounts };
type Result = { ok: true; result: unknown } | { ok: false; code: ErrorCode; message: string };

// Narrow, site-bound reads a handler cannot express through the scoped table reads. Never a DbClient.
function defaultServices(minted: DbClient, siteId: string): ToolServices {
  return {
    funnelReport: (funnelId, from, to) =>
      minted.rpc('get_funnel_report', { p_site_id: siteId, p_funnel_id: funnelId, p_from: from, p_to: to }),
  };
}

const fail = (code: ErrorCode): Result => ({ ok: false, code, message: ERRORS[code].message });

export async function callTool(deps: Deps, name: unknown, rawArgs: unknown): Promise<Result> {
  const started = Date.now();
  const { service, principal } = deps;
  const first = await consumeRateLimit(service, principal.keyId, 1, principal.rateLimit, deps.timeoutMs);
  const tool = (deps.lookup ?? getTool)(name);
  if (!tool) return fail(first === 'ok' ? 'unknown_tool' : first);   // no tool, no audit row to write
  const { meta, handler } = tool;
  let detail: AuditDetail = {};

  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...(rawArgs as Record<string, unknown>) } : {};

  const authResult = authorize(principal, meta, args);
  // On success this is the authorized site; on denial there is no authorized site yet, so the audit row still needs
  // a site_id — the key's own primary site, never the caller's (denied) argument.
  const siteId = 'siteId' in authResult ? authResult.siteId : principal.primarySiteId;
  const audit = (outcome: AuditOutcome, extra: { rows?: number | null; bytes?: number } = {}) =>
    recordToolCall(service, { ...detail, api_key_id: principal.keyId, site_id: siteId, tool: meta.name,
      permission: meta.permission, outcome, cost_units: meta.costUnits, duration_ms: Date.now() - started,
      rows_returned: extra.rows ?? undefined, bytes_returned: extra.bytes });

  if (first !== 'ok') { await audit(first); return fail(first); }
  if ('error' in authResult) { await audit(authResult.error); return fail(authResult.error); }

  if (meta.costUnits > 1) {
    const rate = await consumeRateLimit(service, principal.keyId, meta.costUnits - 1, principal.rateLimit, deps.timeoutMs);
    if (rate !== 'ok') { await audit(rate); return fail(rate); }
  }

  delete args.site_id;                                       // checked above; never reaches a handler
  const checked = validateInput(meta.inputSchema, args);
  if (!checked.ok) { await audit('invalid_input'); return { ok: false, code: 'invalid_input', message: checked.message }; }

  const access = await deps.mint(siteId);
  if ('error' in access) {
    // The key holder learns no more than for another site's id; an outage says so.
    const refused = access.error === 'mint_refused';
    await audit(refused ? 'denied_mint' : 'error');
    return fail(refused ? 'denied_site' : 'auth_unavailable');
  }
  const minted = access.client;

  try {
    // Only window tools need the zone; one cached read per site (60 s), UTC when it fails.
    const timeZone = 'since' in meta.inputSchema.properties ? await siteTimeZone(minted, siteId) : DEFAULT_TIME_ZONE;
    let partialAt: number | null = null;
    const ctx = {
      db: scopedDb(minted, siteId, meta.tables), siteId, now: deps.now ?? new Date(), timeZone,
      principal: Object.freeze({ keyId: principal.keyId, permissions: principal.permissions }),
      services: (deps.services ?? ((id: string) => defaultServices(minted, id)))(siteId),
      partial: (max: number) => { partialAt = max; },
      annotate: (d: AuditDetail) => { detail = { ...detail, ...d }; },
    };
    // Small groups are suppressed for every tool before anything leaves CortIQ or is measured for the audit row.
    const result = markPartial((deps.suppress ?? suppressSmallCounts)(meta.name, await handler(ctx, checked.value)), partialAt);
    const text = JSON.stringify(result);
    // M3 (final-fixes.md): UTF-8 bytes, not UTF-16 code units.
    await audit('ok', { rows: countRows(result), bytes: new TextEncoder().encode(text).length });
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ToolError) { await audit(err.code); return { ok: false, code: err.code, message: err.message }; }
    console.error('mcp tool failed', meta.name, err instanceof Error ? err.message : 'unknown');
    await audit('error');
    return fail('tool_failed');
  }
}

function countRows(result: unknown): number | null {
  if (!result || typeof result !== 'object') return null;
  for (const v of Object.values(result as Record<string, unknown>)) if (Array.isArray(v)) return v.length;
  return null;
}
