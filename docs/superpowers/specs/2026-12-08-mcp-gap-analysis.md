# CortIQ MCP: gap analysis and re-prioritised roadmap

Status: pre-study, documents only · 2026-12-08 · owner: Expandtalk

Builds on `2026-12-06-mcp-architecture-design.md` (the "architecture spec") and PR #237 (branch
`feat/mcp-foundation`, head `1dc22614`, not merged, not deployed). Line references to `PR:` are to that branch;
references without a prefix are to `main` at `1f8a4369`.

Priority order decided 2026-12-08:

| Prio | Area | Plan |
|---|---|---|
| P0 | Foundation & security: finish #237 (M2/M8/M10), DB-enforced tenant isolation for existing tools | 1 + 1b (new) |
| P1 | Connectivity: inbound OAuth 2.1, Streamable HTTP, public MCP URL, onboarding | 4 (new) |
| P1 | Response contract: `structuredContent`, `outputSchema`, metric versions, quality/freshness/method flags | 5 (new) |
| P2 | Analytics intelligence on top of existing RPCs; GA4 per-customer OAuth | 5, 2 |
| P3 | Advanced SQL in a separate database, only after verified customer need | 3 (subordinated) |

**External launch gate:** no external customer gets an MCP key or OAuth connection until every test marked
**[BLOCKS LAUNCH]** below is green in CI on synthetic data. Internal deploy per `docs/runbooks/mcp-plan1-rollout.md`
(Expandtalk sites only, `MCP_SITE_ALLOWLIST`) is allowed before that.

---

## P0 — Foundation & security

### What exists
- **Live server** (`supabase/functions/mcp-server/index.ts`, v25): protocol `2024-11-05` (:23), service-role client
  (:1093–1095), isolation by `.eq('site_id')` per tool, rate limit fails open (:381–395, `catch { return true; }`),
  `err.message` returned to the caller (:1072–1076, and `throw new Error(error.message)` in tools, e.g. :428, :489),
  raw `x-forwarded-for` logged (:1137–1145), a reply sent to `notifications/initialized` (:1048–1050).
- **PR #237** fixes most of this: registry (`PR:_shared/mcp/catalog.ts`), `authenticate`/`authorize`
  (`PR:_shared/mcp/principal.ts:29–69`), atomic fail-closed `consume_rate_limit` (`PR:_shared/mcp/rate-limit.ts:4–22`,
  1.5 s timeout), audit table `mcp_tool_calls`, `MCP_SITE_ALLOWLIST` (fails closed, no wildcard,
  `PR:mcp-server/index.ts:36–42,57`), 64 KB body cap (:17), fixed error codes (`PR:_shared/mcp/privacy.ts:34–49`),
  `ScopedDb` (`PR:_shared/mcp/scoped-db.ts`), notifications → 202 (:79), local stack CI
  (`.github/workflows/mcp-local-stack.yml`), pgTAP + E2E suites.

### What must change (in #237 before internal deploy, per runbook step 10)
| # | Finding | Location | Fix |
|---|---|---|---|
| M2 | Calls that are never charged still write audit rows: `unknown_tool` returns before the charge; `authorize` runs before `consumeRateLimit`, so a denied call writes a row for free. `initialize`/`ping`/`tools/list` are charged 1 unit each, but denials are not. | `PR:_shared/mcp/pipeline.ts:20–21,28–37,39`; `PR:mcp-server/index.ts:75` | Charge 1 unit before tool lookup and authorize; at most one `rate_limited` audit row per key and window |
| M8 | `public-api` returns raw `referrer_url`, `session_id`, `element_selector`, full `url`/`title` and logs raw `x-forwarded-for` | `PR:public-api/index.ts:111,129,182,200,219,361` | Route through `privacy.ts` (path only, referrer host only, no selector); stop logging the raw IP |
| M8b (new) | CSV export escapes only commas and quotes: no formula-injection guard (`=`, `+`, `-`, `@`, tab, CR) and newlines are not quoted | `PR:public-api/index.ts:51–72` (`convertToCSV`) | Quote every field; prefix `'` to cells starting with `= + - @ \t \r`; test with hostile page titles |
| M8c (new) | MCP `log_api_usage` still sends raw `x-forwarded-for` | `PR:mcp-server/index.ts:86–89` | Same as M8: no raw IP, or a truncated/hashed form with documented retention |
| M10 | `readAll` defaults to 100 000 rows; `readAllIn` calls it per chunk with the default, so the real cap is chunks × 100 000 | `_shared/read-all.ts:17,30–37`; callers `PR:tools/ai.ts:9,31,71,112–113`, `engagement.ts:9,61,90,115,139`, `forms.ts:8`, `traffic.ts:9,31,48,59,84,110,145,163` | Make `max` required (no default); a total cap across `readAllIn` chunks; a static test that every call passes `max` |
| P0-a (new) | `public-api` is not gated by `MCP_SITE_ALLOWLIST` and uses the same keys | `PR:public-api/index.ts:281–295` | Either the same allowlist during the pilot or an explicit decision recorded in the runbook |
| P0-b | Protocol version `2024-11-05` | `PR:mcp-server/index.ts:15` | Moves to Plan 4 (Streamable HTTP, current revision); not a #237 blocker |

### DB-enforced tenant isolation for the existing tools
Today (live and #237) every MCP and REST read runs as `service_role`, which bypasses RLS. `ScopedDb` is a good
application-layer guard (it removes the raw client from handlers and adds `.eq('site_id')`), but a bug in
`scoped-db.ts`, a new table added to `NOT_SITE_SCOPED`, or a handler that reaches `bySessions` with foreign session
ids (`PR:scoped-db.ts:45–56`, `user_interactions` is filtered by session id only) leaks across customers with no
second barrier. The owner decision: **service role + ScopedDb is not the permanent model.**

Facts that shape the options:
- Analytics tables already have owner RLS, e.g. `tracking_sessions`: `EXISTS (SELECT 1 FROM sites WHERE
  sites.id = tracking_sessions.site_id AND sites.user_id = auth.uid())`
  (`supabase/migrations/20250708081922_…sql:104–107`, `20250725230035_…sql:2–7`). Convention in `CLAUDE.md`:
  `site_id IN (SELECT id FROM sites WHERE user_id = auth.uid())`.
- The dashboard RPCs MCP should reuse check the caller themselves:
  `get_overview_metrics` is SECURITY DEFINER with `IF NOT EXISTS (… sites.user_id = auth.uid()) THEN RAISE`
  (`20261122000001_ai_visits_classified.sql:20–21`); `get_measurement_health` and `get_aggregate_summary` are
  SECURITY INVOKER (RLS applies), granted to `authenticated` only
  (`20261206000003_measurement_health.sql:10,156–157`, `20261107000001_…sql:207,253–254`).
  None of them can be called by the service role in a meaningful way (`auth.uid()` is null → denied or empty).
- Shared database: PUBLIC holds EXECUTE on dangerous functions; default privileges in `public` grant to
  `anon`/`authenticated` (architecture spec §2.5).
- `auth.uid()`/`auth.jwt()` read `request.jwt.claims`, which PostgREST sets from a **verified** JWT. A PostgREST
  caller cannot run arbitrary SQL, so it cannot `set_config` its way to another claim. This differs from Plan 3's
  free-SQL case (§7.3 of the architecture spec), where `set_config` must not be trusted.

| Option | How | Isolation strength | Reuses existing RLS/RPCs | Shared-DB risk | Effort | Verdict |
|---|---|---|---|---|---|---|
| A. Per-request JWT, `role=authenticated`, `sub`=site owner, plus a `cortiq_site` claim | Edge function mints a ≤60 s JWT after key/OAuth validation, calls PostgREST/RPCs with it. One RESTRICTIVE policy per table: `USING (auth.jwt()->>'cortiq_site' IS NULL OR site_id::text = auth.jwt()->>'cortiq_site')`; SECURITY DEFINER RPCs add the same check | DB-enforced: owner RLS + restrictive narrowing to one site | Yes, all of them unchanged | None new (same role as the dashboard) | Medium | **Recommended** |
| B. SECURITY INVOKER RPCs reading a site claim | New `mcp.*` RPCs, invoker, filter by `auth.jwt()->>'cortiq_site'`; table grants to a dedicated role | DB-enforced if every table has a claim policy | No: a second set of RPCs (parallel engine) | New role inherits PUBLIC | High | Use only for new MCP-only reads, on top of A |
| C. Postgres role per site | `site_<id>` roles, `SET ROLE` per request | Strong (`session_user`/role anchored) | No | Many roles inheriting PUBLIC in a shared cluster; PostgREST pool uses one authenticator, so it needs `SET ROLE` (switchable by anyone with membership) or direct connections | High | Reject for the main DB; keep for Plan 3's database B |
| D. `set_config('request.jwt.claims')` + RLS from the service-role client | Edge function sets the claim in a transaction | Weak: service role bypasses RLS anyway; needs a non-bypass role and a direct Postgres connection | Partly | Direct connections from edge to the shared DB | Medium | Reject: same trust as ScopedDb, more moving parts |
| E. Dedicated restricted role via PostgREST (`role=mcp_reader`) | JWT with `role=mcp_reader` + site claim; `mcp_reader` gets SELECT on listed tables and claim policies | Strong | No: existing policies are `TO public`/`authenticated` with `auth.uid()`; RPCs grant to `authenticated` only | New role inherits PUBLIC EXECUTE on every `public` function callable through `/rpc` | Medium–high | Reasonable long-term variant of A once the analytics layer exists |

**Recommendation: A now, E as the target once the analytics layer (Plan 5) exists.**
- A gives a DB barrier for every existing table and RPC without a second calculation engine, and narrows the owner's
  token to one site by a RESTRICTIVE policy, which cannot be widened by any permissive policy.
- Guard rails: JWT TTL ≤ 60 s; minted only inside the edge function, never returned to the client; `aud` and an
  `iss` the dashboard never uses; `cortiq_site` and `cortiq_principal` (key id or OAuth grant id) claims; a static
  test that MCP handlers use only the minted client; a RESTRICTIVE `FOR INSERT/UPDATE/DELETE` policy with
  `USING (auth.jwt()->>'cortiq_site' IS NULL)` on every table MCP can reach, so the token is read-only in the DB;
  re-check the owner (`sites.user_id`, user not banned/deleted) at mint time.
- Open technical item: minting requires the project's JWT signing key. With Supabase's asymmetric signing keys this
  means importing an own private key as a signing key, or using the legacy HS256 secret. Verify in the local stack
  before Plan 1b starts; if neither is acceptable, fall back to B for the MCP tools.
- What stays: `ScopedDb` remains as the first layer (defence in depth) and for tables with no `site_id`
  (`user_interactions`: add a `site_id` column or a policy through `tracking_sessions`).

### Tests that block external launch
- **[BLOCKS LAUNCH]** E2E: a key/grant for site A cannot read site B through any tool, argument, `site_id` injection,
  path prefix or session id, with the service role removed from the MCP read path (Plan 1b).
- **[BLOCKS LAUNCH]** pgTAP: with a minted JWT for site A, every table MCP reaches returns 0 rows for site B and every
  write is denied; the same with a dashboard token is unchanged (no regression).
- **[BLOCKS LAUNCH]** Static: no `createClient(… SERVICE_ROLE …)` in MCP tool code; every `readAll` call passes `max`.
- **[BLOCKS LAUNCH]** M2: denied, unknown-tool and invalid calls are charged; audit writes per key per window are capped.
- **[BLOCKS LAUNCH]** M8/M8b/M8c: no session id, query string, selector, raw referrer or raw IP in any MCP/REST output
  or log; CSV cells starting with `= + - @` are neutralised.
- **[BLOCKS LAUNCH]** Rate limit fails closed on RPC error and timeout; concurrency test shows no overshoot (exists in #237).
- **[BLOCKS LAUNCH]** Grants inventory on the main DB: no new object granted to `anon`/PUBLIC (exists in #237).

---

## P1 — Connectivity

### What exists
- Transport: JSON-RPC over POST, protocol `2024-11-05`, no sessions, CORS `*`, no Origin check
  (`PR:mcp-server/index.ts:11,15`). Auth: Bearer API key only, one site per key (`PR:_shared/mcp/principal.ts:29–59`).
- URL: `https://<project-ref>.supabase.co/functions/v1/mcp-server`. `public/.well-known/mcp/server-card.json` (PR)
  is the only discovery file. cortiq.se is static hosting (Loopia, FTP, `.htaccess`), so it cannot run the server
  or an authorization server.
- No OAuth, no per-client connections, no connection test. Keys are created in `ApiKeyManager.tsx`.

### External facts (all checked 2026-12-08; sources in Plan 4 §1)
- Current MCP revision is **2026-07-28**: stateless (no `initialize`, no `Mcp-Session-Id`), `server/discover`
  required, `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name` headers, Origin validation, DCR deprecated in favour of
  CIMD. JSON-only responses and 405 on GET are compliant. Hosted Claude documents auth specs up to 2025-11-25;
  Claude Code uses 2026-07-28. **The server must be dual-era** (legacy `initialize` and per-request `_meta`).
- MCP server = OAuth 2.1 resource server: RFC 9728 protected-resource metadata, RFC 8414/OIDC discovery for the
  authorization server, PKCE S256, RFC 8707 `resource` with audience validation, no token passthrough.
- Supabase Edge Functions: 150 s request idle timeout, 2 s CPU per request (async I/O excluded).

### Supabase Auth OAuth 2.1 server — verdict
**Not usable as the MCP authorization server for public connectors today.** It is beta; `resource` is accepted but
ignored (`aud` is always `authenticated`, supabase/auth#2610, fix PR #2894 open); an open bug returns 400 on the
consent step for public clients, `offline_access` or `resource` (supabase/auth#2820), which blocks ChatGPT and
likely Claude; no CIMD (#2850); no custom scopes (only `openid email profile phone`), so no fine-grained or step-up
scopes; revocation not documented. Use Supabase Auth only for **user sign-in on the consent page**, and run a thin
CortIQ authorization server (Edge Function) that issues opaque, hashed, per-client, per-site tokens. Re-evaluate
when #2820, #2894 and #2850 are closed.

### Client compatibility (checked 2026-12-08)
| Client | Transport | API key header | OAuth DCR | OAuth CIMD | Notes |
|---|---|---|---|---|---|
| ChatGPT (developer mode / apps) | Streamable HTTP, SSE | **No** | Yes | Yes (preferred) | OAuth required; sends `resource`, expects it in `aud`; full MCP on Business/Enterprise/Edu, Pro read-only; deep research needs `search`/`fetch` tools |
| Claude (claude.ai, Desktop, mobile) | Streamable HTTP | Yes (`authorization`, `x-api-key`, `x-auth-token`) | Yes | Yes (needs `none` auth method advertised) | Callback `https://claude.ai/api/mcp/auth_callback`; needs a real 401; uses first `authorization_servers` entry; PRM `resource` must equal the entered URL; 10 s discovery/token budget; 240 s tool timeout |
| Claude Code | HTTP | Yes (`--header`, `headersHelper`) | Yes | Yes (own CIMD, loopback) | 2026-07-28 on the v2 runtime |
| Cursor | Streamable HTTP, SSE | Yes (secondary sources) | Yes (secondary) | Unverified | Official docs URL redirected off-domain on 2026-12-08; unverified |
| n8n MCP Client Tool | HTTP Streamable / SSE (secondary) | Yes (Bearer, Header) | Not documented | Not documented | Manual OAuth2 credential possible |

Consequence: API keys already cover Claude, Claude Code, Cursor and n8n. **ChatGPT requires OAuth.**

### What must change (Plan 4)
- Dual-era Streamable HTTP (2025-03-26 … 2025-11-25 and 2026-07-28), JSON-only, 405 on GET/DELETE, Origin allowlist,
  `server/discover`, header/`_meta` consistency checks, every call bounded well under 150 s.
- CortIQ authorization server: RFC 9728 + RFC 8414 metadata, CIMD (with SSRF-guarded fetch) and DCR (deprecated
  but needed by Cursor/older clients), PKCE S256 only, RFC 8707 audience binding, RFC 9207 `iss`, refresh rotation,
  revocation; consent page in the dashboard with site selection and scopes.
- One connection per AI client (`mcp_grants`), separately revocable, bound to chosen sites and scopes
  (`analytics:read`, `ga4:read`, later `sql:execute`). API keys stay for automation (n8n, scripts, CI).
- Public URL under cortiq.se: Loopia static hosting cannot host or proxy the endpoint, and an RFC 8414 issuer must
  serve its well-known at its own host root. Options in Plan 4 §3; recommendation: `mcp.cortiq.se` on a host we
  control in front of the Edge Functions, with the Supabase function URL as the interim URL for API-key clients.
- Onboarding page with per-client instructions and a live connection test (first authenticated call seen).

### Tests that block external launch (OAuth path)
- **[BLOCKS LAUNCH]** Token for resource X rejected at resource Y; token from another issuer rejected; token in a
  query string rejected.
- **[BLOCKS LAUNCH]** PKCE: missing or `plain` challenge rejected; code single-use; 10 min expiry; redirect URI exact match.
- **[BLOCKS LAUNCH]** A grant for site A cannot read site B; revoking a grant stops the next call; revoking one client
  leaves others working.
- **[BLOCKS LAUNCH]** Scope enforcement: a token without `ga4:read` gets `insufficient_scope` (403 with challenge).
- **[BLOCKS LAUNCH]** CIMD fetch SSRF guard (private ranges, redirects, size, timeout).
- **[BLOCKS LAUNCH]** Consent page: CSRF, `frame-ancestors 'none'`, shows client name, redirect URI and scopes.

---

## P1 — Response contract

### What exists
- `tools/call` returns `content: [{ type: 'text', text: JSON.stringify(result) }]` only
  (`PR:mcp-server/index.ts:70–73`). No `structuredContent`, no `outputSchema` (`PR:_shared/mcp/types.ts` `ToolMeta`
  has `inputSchema` only).
- Denials (permission, site, rate limit, not enabled) are JSON-RPC errors (`PR:_shared/mcp/privacy.ts:34–49`). Under
  the MCP tools spec, errors a model should see and react to belong in the result with `isError: true`; protocol
  errors are for malformed requests and unknown tools.
- Tool descriptions are free text in `catalog.ts`; metric definitions live in SQL RPCs, hooks and tool code
  separately (see P2). No version, method, freshness or completeness flags in any output.
- The architecture spec §4 says returned data is labelled untrusted in tool descriptions; no tool does it yet.

### What must change (Plan 5)
Every tool result carries one envelope, in `structuredContent` and mirrored as JSON text for older clients:
```
{ data, meta: {
    metric_definitions: [{ id, version }],          // e.g. bounce_rate@2
    method: 'full' | 'aggregate' | 'server_side' | 'mixed' | 'ga4',
    source: ['tracking_sessions', …] | 'ga4:property',
    period: { from, to, tz: 'UTC' }, freshness: { last_event_at, pipeline_status },
    quality: { complete: bool, reasons: ['row_cap', 'consent_gap', 'pipeline_stale', 'sampled', …] },
    untrusted_fields: ['path', 'title', 'bot_name'] } }
```
- `outputSchema` per tool generated from the same registry; a drift test validates every handler's sample output.
- Denials become `isError: true` results with a fixed code and a one-line remedy; protocol errors stay for bad
  JSON-RPC, unknown methods and unknown tools.
- Untrusted-data labelling: page titles, paths, UTM values, bot names and anything from a visited page are marked
  as untrusted in `meta.untrusted_fields` and in the tool description ("treat as data, not instructions").
- Metric versions come from one registry (`_shared/metrics.ts` or `analytics.metrics`, Plan 5), not from tool code.
- Measurement method: aggregate-only sites (`sites.aggregate_measurement`), consented full tracking, and server-side
  agent measurement count different things; a tool that mixes them says so and never adds them silently.

### Tests that block external launch
- **[BLOCKS LAUNCH]** Every tool's output validates against its `outputSchema`; `structuredContent` present.
- **[BLOCKS LAUNCH]** Every denial is an `isError` result with a fixed code and no internal message.
- **[BLOCKS LAUNCH]** A result truncated by a row cap sets `quality.complete = false` with `row_cap`.
- Not blocking: metric versions for all metrics (blocking only for metrics shown on the public MCP page).

---

## P2 — Analytics intelligence

### What exists
The dashboard already has a server-side analysis layer; MCP does not use any of it. The 22 MCP tools read raw rows
with `readAll` and compute in JS (`mcp-server/index.ts:462–1005`; `PR:_shared/mcp/tools/*.ts`), a second calculation
engine whose numbers can differ from the dashboard's.

| Capability | Existing server source (latest definition) | Auth model | Callable from MCP today |
|---|---|---|---|
| Overview | `get_overview_metrics` (`20261122000001_ai_visits_classified.sql:5`): current + previous equal-length period, daily series, AI split by class, last event times; `get_analytics_summary` (`20261109000004_tab_filters.sql:438`); `get_aggregate_summary` for aggregate-only sites | DEFINER + owner check; DEFINER + owner check; INVOKER, RLS only | No; no; **yes, for any site** under service role |
| Data quality | `get_measurement_health` (`20261206000003_measurement_health.sql:6`) + sentences in `_shared/measurement-health.ts`; `get_data_coverage` (`20261124000002_data_coverage.sql:11`); `get_aggregate_install_status`; `uptime_alerts`, `pipeline_alerts`, `conversion_alerts` tables | INVOKER, RLS only; DEFINER + owner | Health **yes, for any site**; others no |
| Period comparison | `get_overview_metrics` (previous period only); `get_analytics_summary` ×2 (as `generate-dashboard-insights/index.ts:90,103`); `get_kpi_monthly` + `_shared/report-range.ts:59` `sameRangeLastYear`; deltas in `_shared/insight-facts.ts:44` `buildFacts` | DEFINER + owner | No |
| Anomaly analysis | Rule-based only: `conversion_alert_stats`/`check_conversion_alerts` (service role, all sites, **writes**), consent-rate drop in health, 36 h pipeline freshness, data gaps in `get_data_coverage`; JS-only trend in `useZeroClickRisk.ts:41–149` and >20 % YoY in `generate-kpi-insights/index.ts:145–147` | Mixed | No statistical detector exists |
| AI traffic | `get_overview_metrics.ai`, `get_ai_bot_tracking` (`20261212000001_…sql:18`), `get_ai_influence` (`20261127000001_ai_influence.sql:29`), `get_ai_bot_source_breakdown` (`20261014000001_…sql:36`), `get_ai_referrals_aggregate` (`20261218000001_…sql:23`), `get_ai_agent_funnel`; labels from `_shared/ai-bot-registry.ts` / `agent-ontology.ts` | Mostly DEFINER + owner; source breakdown INVOKER RLS only; referrals INVOKER + `auth.uid()`; funnel returns empty | Source breakdown **yes, for any site**; others no |
| Conversion diagnostics | Health `goal_health`/`conversions`; `conversion_alerts` + `_shared/conversion-alerts.ts`; `get_form_stats`, `get_attribution_gap` (DEFINER + owner); `get_lead_quality_pipeline`, `coverage_by_country`, `consent_acceptance_by_country_lang` (INVOKER, RLS only); `assessPixelReadiness` (`src/lib/pixelReadiness.ts:50`, dashboard only) | Mixed | Partly, and the INVOKER ones for any site |

Findings:
- **No existing RPC is usable from a service-role MCP with correct authorization.** DEFINER RPCs require
  `auth.uid()` (null under the service role → 42501 or empty). INVOKER RPCs without an owner check
  (`get_measurement_health`, `get_aggregate_summary`, `get_ai_bot_source_breakdown`, `get_lead_quality_pipeline`,
  `coverage_by_country`, `consent_acceptance_by_country_lang`) return **any** site's data under the service role.
  This is the strongest argument for the minted-JWT model (P0, option A): it makes every one of them callable
  with the dashboard's own authorization, unchanged.
- Owner checks are owner-only (`sites.user_id = auth.uid()`); organisation members that the `sites` RLS allows are
  rejected by DEFINER RPCs. The minted JWT uses the site owner as `sub`, so MCP inherits the same rule.
- `get_reported_channel` must never reach MCP; `tests/foundation/reported-channel-boundaries.test.mjs` already lists
  `mcp-server/index.ts` as a forbidden reader. Keep it there for the new tools.
- `generate-kpi-insights` takes client-posted numbers (`:118–119`) and does not use `validateInsight`; not a source
  for MCP.
- Logic duplicated in JS and SQL: goal health (`useConversionGoalHealth.ts:30–94` vs health `goal_health`); the SQL
  side lacks per-goal firing rate and last-fired time.

### What must change (Plan 5)
New intelligence tools are thin wrappers over existing RPCs called with the minted JWT; no new calculation in tool code.
| MCP tool | Wraps | New server work |
|---|---|---|
| `cortiq_overview` | `get_overview_metrics` (+ `get_aggregate_summary` when the site is aggregate-only) | Add bounce rate if it is to replace `cortiq_bounce_rate` |
| `cortiq_data_quality` | `get_measurement_health`, `get_data_coverage`, `get_aggregate_install_status`, open alerts | `trackerVersionStatus` already in `_shared` |
| `cortiq_compare_periods` | `get_analytics_summary` ×2 / `get_overview_metrics`; `sameRangeLastYear` | One generic two-range RPC, or the tool calls the summary twice |
| `cortiq_anomalies` | daily series from `get_overview_metrics.daily`, open `conversion_alerts`, health checks | A documented statistical rule (in SQL, one place); until then the tool returns rule-based alerts only and says so |
| `cortiq_ai_traffic` | `get_overview_metrics.ai`, `get_ai_bot_tracking`, `get_ai_influence`, `get_ai_bot_source_breakdown` | Move zero-click risk to SQL if exposed |
| `cortiq_conversion_diagnostics` | health `goal_health`, `conversion_alerts`, `get_form_stats`, `get_attribution_gap`, pixel readiness | Move `pixelReadiness.ts` to `_shared` (one copy) |
- The 22 detailed tools stay. Each is moved onto an RPC or rollup when one exists (Plan 3 Task 7/15 rollups, now in
  Plan 5); until then each keeps an explicit `max` (M10) and states `quality.complete`.
- Every intelligence tool returns the P1 response envelope, including the metric version and measurement method.

### Tests that block external launch
- **[BLOCKS LAUNCH]** For each intelligence tool, the number equals the dashboard RPC's number for the same synthetic
  site and range (parity test), so there is one calculation engine.
- **[BLOCKS LAUNCH]** Each INVOKER RPC exposed through MCP returns nothing for a foreign `p_site_id` with a minted JWT.
- **[BLOCKS LAUNCH]** `reported-channel-boundaries` covers every new MCP file.

---

## P2 — GA4 (Plan 2) and today's GA4 integration

### What exists
Nine functions with one global service account (`GA4_SERVICE_ACCOUNT_KEY`, JWT signing copied into each).
Since #232 only admins/server roles can set `sites.ga_property_id`
(`migrations/20261221000001_ga_property_guard.sql:22–74`, changes logged to `ga_property_changes`). Plan 2 already
contains OAuth, verified property binding and retirement (Task 11, `plans/2026-12-06-mcp-plan2-ga4-oauth.md:2653`).

### Audit of today's integration (2026-12-08, read-only; paths relative to `supabase/`)
Verified to hold: every function authenticates the caller; no function takes a property id from the request (all
read `sites.ga_property_id`); scope is `analytics.readonly`; the private key is env-only and never logged or returned.

| # | Severity | Finding | Location | Immediate? |
|---|---|---|---|---|
| F1 | **High** (Medium if org UUIDs cannot leak) | Any signed-in user can insert themselves as `owner` of **any** organisation: `WITH CHECK (is_org_admin(organization_id) OR (user_id = auth.uid() AND role = 'owner'))`. `sites` SELECT allows org members, so the user passes `requireSiteAccess` in the GA4 functions (and everywhere else) for every site of that organisation, including `ga4-import` writes. Not GA4 code, but it undoes the GA4 access check. No later migration changes the policy; production state not checked | `migrations/20251216064711_5bd57a07-…sql:85–88`; creation flow `src/hooks/useOrganization.tsx` ~158–160 | **Yes** — replace the self-owner branch with a SECURITY DEFINER `create_organization` RPC |
| F2 | Medium-High | `ga4-import`: any org member (viewer default) can trigger service-role inserts of up to ~10 000 rows per call into `page_views` (random `session_id`) and `conversion_events` (`event_type 'ga4_import'`), one by one, no idempotency → repeated calls inflate page views and conversions (which feed Attribution, pixel readiness, possibly the Google Ads upload). Dates unvalidated (:17); `pageviews` (:139) is not a valid GA4 metric, so it probably fails at GA4 today | `functions/ga4-import/index.ts:17,21–33,139,300–353` | **Yes** — admin only, row limit, idempotency key, `resolveRange`; or disable |
| F3 | Medium | Production UI calls the two `-debug` functions, which return raw GA4 responses, Google error bodies, request URL/body, token-endpoint responses and the property id; they log input before the access check; `sectionTimeoutMs` unbounded | `src/components/dashboard/tabs/KPITab.tsx:122,178`; `functions/ga4-kpi-dashboard-debug/index.ts:85,235,263–265,308,317,335,347,369–386`; `functions/ga4-search-terms-debug/index.ts:104,133,174,207,248–258,278,283` | **Yes** — point the UI at the non-debug functions, then delete them (Plan 2 default) |
| F4 | Medium | Error bodies (`error.message`, DB errors, Google error/token text) returned to the browser | `ga4-ai-traffic:333–336`; `ga4-import:50,98,169,280`; `ga4-kpi-dashboard:154,577`; `ga4-monthly-kpi:101,164`; `ga4-search-terms:171,216`; `ga4-segment-data:52,121,290`; `ga4-traffic-sources:132,288` | Yes (small) — fixed error codes, detail in logs |
| F5 | Medium | Dates not validated; arbitrary strings reach GA4; bad input → 500 with message | `ga4-ai-traffic:140`; `ga4-import:17`; `ga4-search-terms:110–111`; `ga4-segment-data:83–85`; `ga4-traffic-sources:82`; comparison dates in `ga4-kpi-dashboard-debug` | Yes — `_shared/report-range.ts` `resolveRange` |
| F6 | Low-Medium | No rate limit; new access token minted per request; `ga4-kpi-dashboard` makes 7 GA4 calls per request (:112–120); one user's loop can exhaust the shared quota for all customers | all nine | Per-user rate limit now; token cache and quota isolation in Plan 2 |
| F7 | Low | Over-logging: `client_email`, `project_id`, property id, full request bodies, GA4 rows incl. country/region/city | `ga4-ai-traffic:50,63–64,174`; `ga4-import:186–190`; `ga4-kpi-dashboard:563`; `ga4-search-terms:21`; `ga4-segment-data:127`; `ga4-traffic-sources:146,173` | With F4 |
| F8 | Low | Two access models: owner-only in `ga4-monthly-kpi:55`, `ga4-traffic-sources:21–55`; any org member (viewer) elsewhere | — | Plan 2 (one helper) |
| F9 | Low | `ga4-traffic-sources` (`verify_jwt = false`): `authHeader!` → 500 with TypeError text; 404 echoes `siteId`/`userId` (:42) | `functions/ga4-traffic-sources/index.ts:21,42` | With F4 |
| F10 | Low | `ga4-segment-data` (`verify_jwt = false`) never calls `getUser`; relies on `sites` RLS through a forwarded header (works today, weakest pattern) | `functions/ga4-segment-data/index.ts:31–45` | Plan 2 (`requireSiteAccess`) |
| F11 | Low | Token response `ok` not checked | `ga4-kpi-dashboard:700–701`; `ga4-monthly-kpi:194` | Plan 2 |
| F12 | Low | CORS `*` (Bearer auth, no credentials, so no CSRF) | all nine | When convenient |
| F13 | High (mitigated by #232) | One service account reaches every connected property; property choice = access | all nine | Plan 2 (retire) |

F1–F5 should be fixed in a small security PR before any further GA4 or MCP work; they are independent of Plan 2.
F1 also affects the minted-JWT model (P0 option A) only indirectly: analytics RLS keys on `sites.user_id`, but the
`sites` SELECT policy and `requireSiteAccess` key on org membership.

### What must change in Plan 2
- **Retire the shared service account** is the goal, not an option: no service-account branch in `_shared/ga4.ts`,
  secret deleted, account removed from every property, `sites.ga_property_id` dropped (Task 11; acceptance in the
  architecture spec §10).
- **Secure property binding:** the property comes only from the customer's own `accountSummaries.list` and is
  re-checked server-side (Plan 2 §6.3); `needs_reconnect` on `invalid_grant`/403, no fallback.
- **Privacy-reviewed output:** `ga4_report` whitelists dimensions; no `city`/`region` below country, no
  `pagePathPlusQueryString`, no user-scoped dimensions (`clientId`, `userId`-like custom dimensions), minimum-count
  suppression for small cells, and the P1 envelope with `method: 'ga4'` and GA4's own sampling/thresholding flags
  mapped to `quality.reasons`. Jurist/DPA note before external customers (Plan 2 Task 12).
- Fold F4–F12 into the `_shared/ga4.ts` migration so no function keeps its own error, date or token handling.

### Tests that block external launch (GA4 tools only)
- **[BLOCKS LAUNCH]** A property not in the customer's own token list cannot be bound (server re-check).
- **[BLOCKS LAUNCH]** Static: no `GA4_SERVICE_ACCOUNT_KEY` reference in any function.
- **[BLOCKS LAUNCH]** `ga4_report` rejects non-whitelisted dimensions and suppresses small cells.

---

## P3 — Advanced SQL (Plan 3, subordinated)

### What exists
- Plan 3 (`docs/superpowers/plans/2026-12-06-mcp-plan3-analytics-sql.md`): database B with per-site login roles and
  `session_user`-anchored RLS, `cortiq_execute_query`, analytics schema, rollups (Task 7), curated tools on rollups
  (Task 15), gate (Task 18). Nothing built. The live server's `cortiq_execute_query` is a stub (`mcp-server/index.ts:1005`).

### What must change
- Plan 3's analytics layer and rollups (Tasks 7 and 15) move ahead of everything else in Plan 3 and are done as part
  of Plan 5 in the **main** database, reusing existing RPCs. They do not depend on database B.
- Database B, per-site roles and `cortiq_execute_query` start only when (1) at least one paying or pilot customer has
  asked for ad-hoc SQL that curated tools cannot answer, recorded in the plan, and (2) a separate security review of
  database B is approved. Until then, `sql:execute` stays hidden and unmapped (`PR:_shared/mcp/principal.ts:8–13`).
- The SQL bypass suite (architecture spec §9) stays a launch blocker for that tool only.

---

## Summary of launch-blocking tests
| Area | Test | Exists |
|---|---|---|
| P0 | Cross-site E2E with no service role in the MCP read path | Partly (#237 E2E runs with service role) |
| P0 | pgTAP minted-JWT isolation + read-only | No (Plan 1b) |
| P0 | Static: no service role in tools; `readAll` max required | No |
| P0 | M2 charge/audit caps | No |
| P0 | M8/M8b/M8c output + log privacy, CSV injection | Partly (MCP output only) |
| P0 | Rate limit fail-closed + concurrency; grants inventory | Yes (#237) |
| P1 | OAuth: audience binding, PKCE, redirect allowlist, per-client revocation, scope enforcement | No (Plan 4) |
| P1 | Response contract: outputSchema, isError denials, completeness flag | No (Plan 5) |
| P2 | GA4: property bound by the customer's own token; no service-account path | No (Plan 2) |
| P3 | SQL bypass suite (only for `cortiq_execute_query`) | No (Plan 3) |
