# CortIQ MCP: foundation, GA4 and SQL — architecture

Status: draft for review · 2026-12-06 · owner: Expandtalk

One spec for three implementation plans. It includes the pre-study (current state, gaps, threat model); the plans
reference this file and do not repeat it.

| Plan | Scope | Depends on |
|---|---|---|
| 1. MCP foundation & analytics | Tool registry, principal + permission interface, atomic fail-closed rate limit, audit log, output privacy, test environment | — |
| 2. GA4 | Per-customer OAuth (`analytics.readonly`), sealed refresh token, verified property binding, `_shared/ga4.ts`, GA4 MCP tools, retire the service account | Plan 1 (registry, permissions) |
| 3. Analytics layer & SQL | Documented views and metrics, rollups, `cortiq_execute_query` in a separate analytics database | Plan 1; architecture decision §7.1 |

**Re-prioritised 2026-12-08** (see "Decisions 2026-12-08" at the end and `2026-12-08-mcp-gap-analysis.md`):

| Prio | Plan | Scope | Status |
|---|---|---|---|
| P0 | 1 | #237 + M2/M8/M8b/M8c/M10 | PR open, internal deploy per runbook allowed |
| P0 | 1b | DB-enforced isolation for existing tools: minted per-request JWT + RESTRICTIVE site/read-only policies | Not started |
| P0 | — | GA4 security fixes F1–F5 (independent small PR) | Not started |
| P1 | 4 | Inbound OAuth 2.1, Streamable HTTP, public MCP URL, onboarding (`plans/2026-12-08-mcp-plan4-connectivity.md`) | Plan written |
| P1 | 5 | Response contract + analytics intelligence on existing RPCs, rollups in main DB (`plans/2026-12-08-mcp-plan5-response-contract-and-intelligence.md`) | Stub |
| P2 | 2 | GA4 OAuth, verified binding, service account retired | Plan written |
| P3 | 3 | Database B + `cortiq_execute_query`, only after verified need + security approval | Plan written, subordinated |

**Gate for all plans:** no new capability is enabled for external customers until customer isolation for that
capability is verified by the tests in §9 on synthetic data. Expandtalk's own sites are the pilot.

---

## 1. Goals and non-goals

Goals
- AI agents (Claude Code, ChatGPT, n8n) can answer analytics questions about one customer's sites through MCP,
  including GA4 data and ad-hoc SQL, without being able to see another customer's data.
- One definition per tool: permissions, docs (SKILL.md, MCPServerConfig) and `tools/list` come from the same registry.
- One definition per metric, usable later by the dashboard and the REST API.

Non-goals (now)
- Inbound MCP OAuth (the client signs in with a CortIQ account). The principal interface in §5.2 is shaped for it;
  building it is a later spec. *(Superseded 2026-12-08: now P1, Plan 4.)*
- Rewriting dashboard hooks or the REST API onto the analytics layer. §7.6 only lists candidates.
- Write tools. Every MCP tool is read-only.

## 2. Current state

### 2.1 MCP server (`supabase/functions/mcp-server`, live v25 since 2026-11-07)
- JSON-RPC, 22 tools (`cortiq_list_sites` … `cortiq_ai_vs_human`), `verify_jwt = false`.
- Auth: `Bearer` API key → SHA-256 → `validate_api_key` RPC → `site_id`. A key is bound to exactly one site
  (`api_keys.site_id NOT NULL` since `20260924000001`).
- Data access: **service-role client**, isolation only by `.eq('site_id', siteId)` in each tool.
- `api_keys.permissions` (default `{read}`) is set by `ApiKeyManager.tsx` but **never checked**.
- `checkRateLimit`: calls `check_rate_limit(uuid,int)`, which counts `api_key_usage` rows for the last hour and
  compares (count-then-compare, not atomic). An RPC error yields `data = null` → denied; a thrown exception is
  caught and returns `true` (**fail open**).
- `log_api_usage` writes endpoint, status, timing, IP and UA to `api_key_usage`; IP/UA nulled after 90 days by
  `run_data_retention()`. The function has no pinned `search_path`.
- `validate_api_key` updates `last_used_at` also for inactive keys and does not return `expires_at`, so the expiry
  check in the edge function never fires.
- `cortiq_execute_query` is a stub (error, not in `tools/list`), but `SKILL.md` and `MCPServerConfig.tsx`
  advertise it (with a price).
- Output: URLs are returned with query strings; `element_text` raw; `cortiq_form_analytics` selects `*`;
  `cortiq_describe_schema` documents raw tables.

### 2.2 REST API (`supabase/functions/public-api`)
- Duplicated copy of the key/rate-limit code. Returns raw rows (URLs, session ids, UTM values) and leaks
  `error.message` on 500.

### 2.3 GA4
- Nine functions read GA4 with one global service account (JWT code copy-pasted): `ga4-ai-traffic`, `ga4-import`,
  `ga4-kpi-dashboard`, `ga4-kpi-dashboard-debug`, `ga4-monthly-kpi`, `ga4-search-terms`, `ga4-search-terms-debug`,
  `ga4-segment-data`, `ga4-traffic-sources`.
- Property choice = data access, because every customer's property is shared with the same account. Since #232,
  only admins/server roles can set `sites.ga_property_id`, and changes are logged (`ga_property_changes`).
  Incident review: `docs/security/2026-12-06-ga4-property-incident-review.md`.
- Two sites use GA4 today, both Expandtalk's.

### 2.4 Reusable components
| Component | Reuse |
|---|---|
| `_shared/google-ads-oauth.ts`: `sealToken`/`openToken` (AES-256-GCM, AAD, `v1:` prefix), `signState`/`verifyState` (HMAC, 10 min) | GA4 OAuth (plan 2), with its own key and AAD |
| `google-ads-oauth` function, `google_ads_connections` (owner SELECT) + `google_ads_tokens` (service role only) | Template for `ga4_connections` / `ga4_tokens` |
| `_shared/site-access.ts` `requireSiteAccess` | Dashboard-called GA4 functions |
| `ApiKeyManager.tsx`, `MCPServerConfig.tsx`, `api_keys`, `api_key_usage` | Plan 1 builds on them; no new key system |
| `get_overview_metrics` and other report RPCs | Metric definitions to lift into the analytics layer |
| `daily_site_stats`, `mv_top_pages` | Unused; do not build on them (read-performance note: remove) |

### 2.5 Database facts that constrain the design
The Supabase project is shared with other applications (banks, Polymarket and others).
- **PUBLIC holds EXECUTE on dangerous functions** (e.g. `net.http_post`, `cron.schedule`). Every role, including any
  new role, inherits PUBLIC. Revoking from PUBLIC affects the other applications; `pg_cron` jobs run as `postgres`,
  which would need explicit grants first.
- **Default privileges in `public`** grant new tables and functions to `anon` and `authenticated`. Anything created
  in `public` is exposed through PostgREST unless revoked each time.
- Many SECURITY DEFINER functions exist; the 2026-09-23 lockdown missed at least one (`run_canary_retention`,
  fixed in #233). An inventory query is part of plan 1's tests (§9).
- `sites.google_ads_access_token` exists as a column: check whether it holds plaintext tokens; if so, plan 2 drops
  it after confirming the secret-box path covers all reads.

## 3. Gap analysis

| # | Gap | Severity | Plan |
|---|---|---|---|
| G1 | Isolation is application-layer only (service role + `.eq`) | High | 1 (tests + data access helper), 3 (DB-anchored) |
| G2 | Permissions never checked | High | 1 |
| G3 | Rate limit not atomic, fails open on exceptions | Medium | 1 |
| G4 | `validate_api_key`: no `expires_at`, touches inactive keys; `log_api_usage` no `search_path` | Medium | 1 |
| G5 | Output returns query strings, session ids, raw element text, `select('*')` | Medium (personal data) | 1 |
| G6 | REST API duplicates auth, leaks error messages, raw rows | Medium | 1 (shared auth module); output changes listed only |
| G7 | Docs advertise a disabled tool | Low (trust) | 1 |
| G8 | GA4 via one global service account; property choice = access | High (mitigated by #232) | 2 |
| G9 | GA4 code copied into nine functions | Low (maintenance) | 2 |
| G10 | No SQL path; shared DB unfit for customer SQL | — | 3 |
| G11 | No rollups; tools scan raw tables | Medium (cost/speed) | 3 |

## 4. Threat model

Assets: customers' analytics data (pseudonymous personal data: session ids, URLs, UA-derived fields), GA4 data,
GA4 refresh tokens, other applications' data in the shared database.

| Actor | Capability | Main threats | Controls |
|---|---|---|---|
| Holder of a valid key for site A | Calls any advertised tool | Read site B (parameter tampering, SQL tricks); exceed quota; extract personal data | Site from key only, never from input (§5.2); permission per tool; atomic rate limit; output privacy; SQL in separate DB with DB-anchored isolation |
| Leaked or stolen key | Same as above | Silent long-term use | Expiry enforced; `last_used_at`; audit log; revocation in UI |
| Unauthenticated caller | Network access | Use functions without auth (as #232/#233) | `verify_jwt` is not auth; owner check in code; inventory test |
| Prompt-injected agent | Acts on content in returned data | Exfiltrate via tool calls; run expensive SQL | Read-only tools; per-call limits; returned data is labelled untrusted in tool descriptions |
| Malicious SQL author (plan 3) | Arbitrary SELECT | `set_config`/`SET ROLE`, PUBLIC functions (`http_post`, `dblink`), catalog reading, resource exhaustion, other apps' schemas | Separate database (§7.1), dedicated role with no PUBLIC inheritance of dangerous functions, isolation via `session_user`, timeouts, validation as extra layer |
| Customer of GA4 OAuth | Chooses a property | Bind a property they cannot access | Property listed from their own token (§6.3) |
| Operator error | Migration in shared DB | Grant to PUBLIC/anon via defaults | New objects outside `public`; grant inventory test; dry-run before `db push` |

## 5. Plan 1 — MCP foundation & analytics

### 5.1 Tool registry (`supabase/functions/_shared/mcp/registry.ts`)
One entry per tool:
```ts
interface ToolDef {
  name: string;                 // 'cortiq_top_pages'
  title: string; description: string;
  inputSchema: JsonSchema;      // MCP schema, also validates input
  permission: Permission;       // 'analytics:read' | 'ga4:read' | 'sql:execute'
  dataClasses: DataClass[];     // 'aggregate' | 'url_path' | 'pseudonymous_id' ...
  costUnits: number;            // rate-limit weight (default 1)
  status: 'live' | 'beta' | 'disabled';
  handler: (ctx: ToolContext, input: unknown) => Promise<unknown>;
}
```
- `tools/list` = registry entries with `status !== 'disabled'` **and** a permission the principal holds.
- `SKILL.md` tool section and the MCPServerConfig tool list are generated (`scripts/gen-mcp-docs.mjs`); a foundation
  test fails on drift (same pattern as `gen-ontology-sql.mjs --check`). This removes G7.
- The existing 22 tools move into the registry unchanged in behaviour except §5.5.

### 5.2 Principal and permission interface (`_shared/mcp/principal.ts`)
```ts
interface Principal {
  kind: 'api_key';              // later: 'oauth_user'
  id: string;                   // api_keys.id
  siteIds: readonly string[];   // from the key, never from input
  permissions: ReadonlySet<Permission>;
  rateLimit: { perHour: number };
}
authenticate(req): Promise<Principal | AuthError>
authorize(principal, tool, input): SiteId | AuthError   // site must be in principal.siteIds
```
- MCP and `public-api` use the same module (G6). Inbound OAuth later only adds an `authenticate` branch.
- A `site_id` argument, when a tool accepts one, is checked against `principal.siteIds`; default is the only site.
- Permissions: `analytics:read` (existing tools; the current `read` maps to it), `ga4:read`, `sql:execute`.
  `sql:execute` is never granted by default and is off in the UI until plan 3 passes its gate.
- `validate_api_key` v2 returns `expires_at`, `permissions`, `rate_limit`; only active, unexpired keys match and
  get `last_used_at` touched; `SET search_path = ''`. Same for `log_api_usage` (G4).

### 5.3 Rate limit (atomic, fail closed)
- New table `mcp_rate_buckets(api_key_id, window_start, used)` with PK; RPC
  `consume_rate_limit(key, cost, limit)` does `INSERT … ON CONFLICT DO UPDATE SET used = used + cost
  RETURNING used <= limit` in one statement. Fixed 1-hour window, cost from the registry.
- Any error, timeout (1.5 s) or exception → deny with 503/`rate_limit_unavailable`. No fail-open path.
- Service role only; not in `public` default grants (explicit `REVOKE … FROM PUBLIC, anon, authenticated`).

### 5.4 Audit log
- `mcp_tool_calls`: `api_key_id`, `site_id`, `tool`, `permission`, `outcome` (`ok` | `denied_permission` |
  `denied_site` | `rate_limited` | `error`), `duration_ms`, `rows_returned`, `bytes_returned`, `created_at`.
  For SQL (plan 3) also `sql_hash` and the normalized statement text; never result data.
- No IP/UA here; those stay in `api_key_usage` (90-day nulling). Retention 400 days, service role only.
- Owners can read their own sites' rows through a SECURITY INVOKER RPC (shown in MCPServerConfig as "recent calls").

### 5.5 Output privacy (G5)
- URLs: path only (query string and fragment stripped), with `_shared/aggregate.js` masking of ids/emails in paths.
- No session ids, visitor ids, IPs, raw `element_text`, `form_data` or field values in any tool output.
  `cortiq_form_analytics` selects named columns.
- Small counts (changed 2026-12-14, before the first external site): `_shared/mcp/small-counts.ts`, applied by the
  pipeline to every result. A group counted from fewer than 5 sessions or events is left out of a list
  (`suppressed_groups`, `privacy_note`) or shown as `"<5"` where it is a single figure; its averages and rates are
  null. Totals beside a list are recomputed from the shown rows; device shares are of the shown sessions. Training and
  citation crawler rows are not suppressed (not people); agentic and unknown bot rows are. The journey fallback is
  grouped, never one row per session. One rule per catalog tool (`mcp-small-counts.test.mjs`). Known limit: a total
  from one tool minus shown rows from another (e.g. sessions summary − daily series) can bound hidden groups; no
  cross-tool rounding is done. The reported-channel table still never reaches MCP.
- public-api (same keys): `referrers` drops hostnames under 5. The record-level endpoints (visits, pages, agents,
  conversions, heatmaps) cannot be suppressed per group, so they need `records:read`, which `create_api_key` never
  grants; an admin adds it per key by SQL (`20261231200016`). Without it: 403 `records_read_required`, no table read.
- Errors: fixed codes and messages; internal `error.message` only to logs.

### 5.6 Isolation in plan 1
*(2026-12-08: interim only. Plan 1b replaces the service role in the MCP/REST read path with a minted per-request
JWT so RLS and the dashboard RPCs enforce isolation; see Decisions 2026-12-08.)*
The service role stays for the existing tools in plan 1 (moving them onto the analytics layer is plan 3). Controls:
- Handlers get a `ctx.db` that only exposes `from(table)` pre-filtered with `.eq('site_id', ctx.siteId)`; the raw
  client is not passed to handlers.
- A static test fails if any handler references `createClient`, `.rpc(` without `p_site_id: ctx.siteId`, or a table
  not declared in its registry entry.
- E2E tests against the local stack with two synthetic customers (§9).

### 5.7 UI
- ApiKeyManager: permission checkboxes (`analytics:read` default, `ga4:read` when GA4 is connected, `sql:execute`
  hidden until plan 3's gate), expiry, last used. MCPServerConfig: generated tool list, recent calls.

## 6. Plan 2 — GA4

### 6.1 `_shared/ga4.ts`
- `ga4Client(siteId)` → loads the site's GA4 connection, opens the sealed refresh token, exchanges it for an access
  token (cached per isolate until expiry), returns `runReport`, `runRealtimeReport`, `getMetadata`.
- No service-account branch. If the site has no OAuth connection: `ga4_not_connected`.
- All nine functions move to it; the two `-debug` functions are deleted unless a current use is found.

### 6.2 OAuth flow (reuses the Google Ads pattern after review)
- Edge function `ga4-oauth`: `start` (owner check via `requireSiteAccess`, signed state with site id, user id,
  nonce, 10 min), `callback` (verify state, exchange code, scope must equal `analytics.readonly`, seal refresh
  token), `disconnect` (revoke at Google, delete token row).
- `sealToken`/`signState` are extracted to `_shared/secret-box.ts` with a purpose parameter; GA4 uses its own key
  `GA4_TOKEN_KEY` and AAD `cortiq-ga4-refresh-token-v1`. Google Ads keeps its key and AAD (no re-sealing).
- Review before reuse (part of plan 2): state replay (nonce single-use), redirect URI fixed, PKCE, token row
  deletion on site deletion (FK cascade), key rotation path (`v2:` prefix).

### 6.3 Verified property binding
- After callback, list properties with the Admin API (`accountSummaries.list`) using **the customer's token**.
  The customer picks one; the server re-checks it is in that list before saving.
- `ga4_connections(site_id PK, google_account_email_hash, property_id, property_name, verified_at, connected_by)`:
  owner SELECT, writes through the function only. `ga4_tokens(site_id PK, sealed_refresh_token)`: service role only.
- Re-verification: each token refresh that fails with `invalid_grant`, or a 403 on the property, marks the
  connection `needs_reconnect`; no fallback.
- `sites.ga_property_id` and the #232 guard stay until the service account is retired, then the column is dropped.

### 6.4 MCP tools
- `ga4_report`: whitelisted dimensions/metrics (from `getMetadata`, cached), date range ≤ 400 days, row limit.
  `ga4_realtime` (optional). Permission `ga4:read`; requires a verified connection for the key's site.

### 6.5 Pilot and retirement
1. Connect both Expandtalk sites with OAuth; compare a fixed report against the service-account result.
2. Switch the functions to `_shared/ga4.ts`.
3. When both sites have worked on OAuth for 7 days: delete the service-account secret, remove the account's access
   in the GA4 properties, drop `sites.ga_property_id`.

## 7. Plan 3 — Analytics layer & SQL

### 7.1 Architecture decision: where customer SQL runs

| | A. Isolated schema in the shared database | B. Separate analytics database (recommended) |
|---|---|---|
| Blast radius of a bug | Other applications' data in the same cluster; PUBLIC functions (`net.http_post`, `cron.schedule`) reachable unless revoked from PUBLIC for the whole project | Only CortIQ analytics data |
| Effort to harden | Revoke PUBLIC grants project-wide (touches other apps and cron), override default privileges, audit every SECURITY DEFINER function, keep it so | New database with nothing granted to PUBLIC from the start |
| Data freshness | Live | Sync lag (target ≤ 1 h) |
| Cost | None extra | One more Postgres (Supabase project in the same EU region, or managed Postgres) |
| Data minimisation | Raw tables next door | Only curated, pseudonymised data copied |

**Decision: B.** The shared database's PUBLIC grants and default privileges make A a project-wide hardening job
whose failure exposes other applications. A separate database limits a mistake to CortIQ's curated data.
The curated tools in plans 1–2 stay in the main database; only free SQL uses B. This does not block plan 1.

Open for the plan: provider (second Supabase project vs other managed Postgres), sub-processor/DPA impact
(none if the same Supabase EU region), and whether pg_cron/pg_net are installed at all (they should not be).

### 7.2 Analytics layer (schema `analytics`, never `public`)
- Documented views/tables, one per concept: `sessions`, `page_views` (path only), `ai_bot_hits`
  (registry classification), `form_sessions`, `conversions`, plus daily rollups `site_daily`, `page_daily`,
  `source_daily`, `bot_daily`. Each column has a comment; `cortiq_describe_schema` reads those comments.
- Pseudonymisation: session ids become per-site keyed hashes; no IP, UA string, referrer query string, form values,
  click ids or hashed emails. Reported-channel data never enters.
- Metric definitions (`analytics.metrics`: name, SQL expression, description, unit) are the single source for
  `bounce_rate`, `engaged_visit`, etc.; existing tools and later the dashboard/REST API read them.
- Rollups: this spec defines them; the read-performance "rollups" item is covered here. They are built in the main
  database first (used by the curated tools), then synced to B.

### 7.3 Isolation anchored in a trusted database identity (database B)
- Customer context is **not** a session/transaction setting. `set_config`/`SET` can change those; even with
  `SET LOCAL` the caller's own SQL runs in the same transaction.
- One database role per site (`site_<uuid-short>`), `LOGIN`, `NOINHERIT`, member of nothing, password generated and
  sealed server-side. RLS on every table:
  `USING (site_id = (SELECT site_id FROM analytics.role_sites WHERE role_name = session_user))`.
  `session_user` cannot be changed by `SET ROLE`/`set_config`; the role has no membership to switch to.
- Tables owned by a separate owner role; `FORCE ROW LEVEL SECURITY`; the site role has only `SELECT` on
  `analytics.*` and `USAGE` on that schema. Views are `security_invoker = true` so RLS applies to the caller.
- `security_barrier` is used on views with filters to stop leaking via functions in predicates, but it does not
  replace grants and RLS.
- SQL never runs as the service role or as any role with `BYPASSRLS`.

### 7.4 Grants inventory in database B (enforced by test)
- `REVOKE ALL ON SCHEMA public FROM PUBLIC`; `REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC`;
  `ALTER DEFAULT PRIVILEGES … REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` for the owner role.
- No `dblink`, `postgres_fdw`, `pg_net`, `http`, `pg_cron`, `file_fdw`, `adminpack`, `lo_*` access.
- Test: for each site role, list every function/table/schema it can use via `has_*_privilege`, effective role
  memberships (`pg_auth_members` recursive) and SECURITY DEFINER functions it can execute; compare to an allowlist.

### 7.5 Execution path (`cortiq_execute_query`)
- Edge function connects to B as the key's site role (direct Postgres connection, TLS), in a
  `BEGIN READ ONLY` transaction with `statement_timeout = 5s`, `idle_in_transaction_session_timeout`,
  `work_mem` cap, `temp_file_limit`, and fetches at most 1 000 rows / 1 MB.
- Role defaults via `ALTER ROLE … SET`. A session can still change `statement_timeout` with `SET`/`set_config`,
  so the gateway does not rely on it: it also cancels the backend (`pg_cancel_backend` from a separate admin
  connection) after 5 s and closes the connection. Isolation never depends on these settings (§7.3).
- Validation (complementary, not the barrier): parse with `pg_query` (WASM); single statement; SELECT/WITH only;
  deny lists for functions (`set_config`, `pg_sleep*`, `pg_read_*`, `lo_*`, `dblink*`), `pg_catalog` beyond a
  small allowlist, and any schema other than `analytics`.
- Permission `sql:execute`, cost units 10 per call, logged with `sql_hash` (§5.4).

### 7.6 Reuse by dashboard and REST API (investigation only)
Candidates once metrics live in `analytics.metrics`: `get_overview_metrics`, `useZeroClickRisk`,
`useConversionGoalHealth`, `useAIAgentJourney`, REST `/v1/stats`. Plan 3 writes a short list with effort; no
rewrite in this project.

## 8. Data protection
- MCP output contains aggregates and URL paths, no direct identifiers (§5.5). SQL sees pseudonymised data only.
- GA4 OAuth: CortIQ stores a sealed refresh token and the property id; the Google account email only as a hash.
  Privacy policy and DPA: name GA4 read access as a processing activity (DPA update before external customers).
- Database B: new storage location of pseudonymised data; record it in the DPA; same EU region.
- Audit log: no IP/UA, 400 days; usage log IP/UA 90 days (existing).
- Customers' agents may send returned data to their AI provider; MCPServerConfig states this.

## 9. Test environment and tests

**Local stack (option A):** Supabase CLI local stack in Docker (`supabase start`), migrations applied from the repo,
edge functions served locally. Runs in CI (GitHub Actions service with Docker).
- Fixture migration (test only) creating stub schemas, roles and grants that mirror the other applications in the
  shared database, generated from a prod inventory query (names and grants only, no data). This makes PUBLIC and
  default-privilege effects visible in tests.
- Synthetic customers: two companies, three sites, keys with different permissions; synthetic events only. Never
  real customer data, and no security tests against prod.

**Suites**
- pgTAP: grants inventory (main DB: new objects; DB B: full allowlist), RLS per table, `consume_rate_limit`
  atomicity under concurrency, `validate_api_key` v2.
- E2E (MCP over HTTP): site A key cannot read site B through any tool or argument; permission denial per tool;
  rate limit at limit and on RPC failure; output contains no query strings/session ids; error bodies are generic.
- SQL bypass suite (plan 3): `set_config`, `SET ROLE`, `RESET SESSION AUTHORIZATION`, function calls in
  predicates on views, catalog reads, `pg_sleep`, huge cross joins, recursive CTEs, multiple statements, comments
  and dollar quoting to evade the parser, `COPY`, `DO`, prepared statements.
- Existing foundation tests stay (`node --test`, PGlite) for fast unit checks.

## 10. Acceptance criteria

Plan 1
- [ ] All 22 tools served from the registry; `tools/list`, SKILL.md and MCPServerConfig generated; drift test.
- [ ] Every call: authenticate → authorize (permission + site) → consume rate limit → handler → audit row.
- [ ] Rate limit fails closed on error/timeout; concurrency test shows no overshoot.
- [ ] `validate_api_key` v2 enforces expiry/active; `public-api` uses the shared module; no `error.message` leaks.
- [ ] Output privacy rules in §5.5 hold for all tools (tested).
- [ ] Local stack + CI job running pgTAP and E2E on synthetic data; isolation suite green.
- [ ] `cortiq_execute_query` removed from docs until plan 3.

Plan 2
- [ ] `ga4-oauth` reviewed and deployed; tokens sealed with their own key/AAD; property chosen from the customer's
      own list and re-checked server-side.
- [ ] All GA4 functions use `_shared/ga4.ts`; no service-account code path remains.
- [ ] Both Expandtalk sites on OAuth for 7 days; service account removed; `sites.ga_property_id` dropped.
- [ ] `ga4_report` MCP tool behind `ga4:read`.

Plan 3
- [ ] Database B provisioned; grants inventory test green; no dangerous extensions.
- [ ] Analytics schema, metrics and rollups documented and synced (≤ 1 h).
- [ ] Per-site roles with `session_user`-anchored RLS; bypass suite green.
- [ ] `cortiq_execute_query` behind `sql:execute`, limits enforced, audit with `sql_hash`.
- [ ] Reuse list for dashboard/REST written.

## 11. Implementation order
1. Plan 1 test environment first (local stack, fixtures, isolation suite against today's server: it shows the
   current gaps as failing tests).
2. Plan 1 registry, principal, rate limit, audit, output privacy; deploy; Expandtalk keys only until the suite is
   green, then customers.
3. Plan 2 OAuth + `_shared/ga4.ts`; Expandtalk pilot; retirement.
4. Plan 3: provision B and grants test → analytics layer and rollups → per-site roles → SQL tool; Expandtalk only
   until the bypass suite is green.

## 12. Open questions
1. Database B provider and cost ceiling (§7.1).
2. Price per SQL call: SKILL.md says 25¢; keep, or drop pricing during beta?
3. Do any agents use multi-site keys today? (Keys are single-site; a multi-site principal is supported by the
   interface but needs a UI decision.)
4. Keep `ga4-*-debug` functions? Default: delete.

---

## Decisions 2026-12-08

Basis: `2026-12-08-mcp-gap-analysis.md`. These override §10/§11 where they differ.

1. **Order:** P0 = Plan 1 (#237 + M2/M8/M8b/M8c/M10), Plan 1b (DB-enforced isolation) and GA4 fixes F1–F5 in a
   separate small PR. P1 = Plan 4 (connectivity) and Plan 5 (response contract + intelligence), in parallel after 1b.
   P2 = Plan 2 (GA4 OAuth). P3 = Plan 3 (SQL), gated.
2. **Service role + ScopedDb is interim.** It may ship internally with #237. Before any external customer, Plan 1b
   moves every MCP read to a per-request minted JWT (≤ 60 s, `role=authenticated`, `sub` = site owner,
   `cortiq_site` claim) plus RESTRICTIVE policies (site narrowing, write deny when the claim is present) and a claim
   check in SECURITY DEFINER RPCs. Target state: a dedicated `mcp_reader` role (option E). Rejected: a Postgres role per
   site (C) and `set_config` from the service role (D). Open item: the signing key (imported asymmetric key or the
   legacy HS256 secret) — decided in Plan 1b Task 0.
3. **Inbound OAuth is a P1 goal** (the §1 non-goal is superseded). CortIQ runs its own thin authorization server
   (`mcp-oauth`, opaque hashed per-client tokens, `mcp_auth` schema); Supabase Auth is used only for sign-in on the
   consent page. Re-evaluate Supabase's OAuth server when supabase/auth #2820, #2894 and #2850 are closed.
4. **Transport is dual-era:** legacy `initialize` (2025-03-26 … 2025-11-25) and stateless 2026-07-28 with
   `server/discover`, on one endpoint, JSON responses only.
5. **Public URL:** `https://mcp.cortiq.se/` via a reverse proxy we control (new sub-processor, jurist review). Until
   then the Supabase function URL is the interim endpoint for API-key clients only.
6. **Connections:** one OAuth grant per client, scoped to chosen sites and scopes, revocable per client in Settings.
   API keys remain for automation (n8n, scripts, CI).
7. **Response contract** (data + meta: definitions, method, source, period, freshness, quality, untrusted fields) is
   required before new intelligence tools; new tools reuse existing RPCs, never a parallel engine.
8. **Plan 3 is gated:** its rollups and metric registry (Tasks 7, 15) move to Plan 5 in the main database; database B
   and `cortiq_execute_query` only after a verified customer need and a separate security approval.
9. **GA4:** the service account is retired in Plan 2 (static test that no service-account path remains); the GA4
   MCP output is privacy-reviewed before release.
