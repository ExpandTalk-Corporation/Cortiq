# MCP Plan 1 — Foundation (auth, scoping, rate limit, audit, docs) Implementation Plan

> **Amended 2026-12-08** (`docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md`, P0):
> - Before internal deploy, PR #237 must close M2 (charge before lookup/authorize, capped audit writes), M8 (public-api
>   output privacy, no raw IP), M8b (CSV formula injection in `public-api` `convertToCSV`), M8c (raw IP in MCP
>   `log_api_usage`) and M10 (`readAll` `max` required, total cap across `readAllIn` chunks).
> - Service role + `ScopedDb` (§5.6 of the spec) is **interim only**. Follow-up **Plan 1b**: MCP and REST reads run
>   with a short-lived minted JWT (`sub` = site owner, `cortiq_site` claim) plus RESTRICTIVE site and read-only
>   policies, so existing RLS and dashboard RPCs enforce isolation. External launch is blocked on Plan 1b's tests.
> - Protocol version / Streamable HTTP and OAuth move to Plan 4; `structuredContent`/`outputSchema`/`isError`
>   denials to Plan 5. Not #237 blockers.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the existing 22 MCP tools behind one shared, tested foundation: a principal with explicit permissions
and expiry, a site-scoped database wrapper that tools cannot bypass, an atomic fail-closed rate limit charged per tool
cost, an audit row per tool call, generated docs/UI from one tool catalog, and a local test stack (Docker + pgTAP +
E2E) that proves customer isolation before any external customer gets the new server.

**Architecture:** New shared module `supabase/functions/_shared/mcp/` (types, privacy, input validation, principal,
rate limit, audit, scoped DB, catalog, tool handlers, registry, pipeline). `mcp-server/index.ts` becomes a thin
transport over `pipeline.callTool`; `public-api` reuses `authenticate` + `consumeRateLimit`. Three migrations:
`validate_api_key` v2 (expiry, active-only touch, permission CHECK), `mcp_rate_buckets` + `consume_rate_limit`, and
`mcp_tool_calls` + owner-checked read RPC + retention. `scripts/gen-mcp-docs.mjs` generates the SKILL.md tool sections
and `src/lib/mcp-tools.generated.ts` from the catalog; the build fails on drift.

**Tech Stack:** Deno Edge Functions (TypeScript), Supabase Postgres 15+/PostgREST, Node 24 `node --test` with type
stripping, PGlite (`@electric-sql/pglite`) for grant tests, Supabase CLI 3.5.0 + Docker for local stack, pgTAP via
`supabase test db`, React 18 for the two UI components.

**Spec:** `docs/superpowers/specs/2026-12-06-mcp-architecture-design.md` (§1–5, §8–11). Plan 2 (GA4 OAuth) and Plan 3
(isolated SQL) build on this plan and are out of scope here.

---

## Global Constraints

1. **No new capability reaches external customers before isolation is verified.** The rewritten `mcp-server` deploys
   with `MCP_SITE_ALLOWLIST` set to Expandtalk's own site ids until Task 14's full suite is green on the local stack.
   Removing the allowlist is a separate, explicit step in the runbook, never part of a task.
2. **PUBLIC applies to every role.** Every new table/function: `REVOKE ALL … FROM PUBLIC, anon, authenticated`, then a
   DO-loop that revokes from *any other* grantee found in the ACL (default privileges set by other apps sharing the
   DB), then explicit `GRANT` to the intended role only. pgTAP asserts `proacl`/`relacl` is not NULL (NULL = default
   = PUBLIC EXECUTE for functions) and has no grantee `0` (PUBLIC).
3. **RLS + grants are the barrier; code checks are extra.** New tables have RLS enabled. Service-role-only tables have
   no policies. SQL/input validation in TypeScript is defence in depth and is never the only check.
4. **Shared database.** Before any push: `supabase db push --remote --dry-run` and show the output to Daniel. Never
   `db reset` against remote. Never run security tests against prod — synthetic data on the local stack only.
5. **Public repo.** No customer names, domains, site ids, other apps' schema/role names, or real API keys in any file.
   The other-apps fixture uses aliases (`ext_app_1`, …). Real inventory output stays on Daniel's machine.
6. **Node type stripping.** `_shared/mcp/*.ts` is imported directly by `node --test`: use `import type` for type-only
   imports, no `enum`, no `namespace`, no parameter properties, explicit `.ts` extensions in relative imports.
7. **Deno compatibility.** `_shared/mcp/*` must not import `node:*` or npm packages; only `../supabase.ts`-style
   relative imports and Web APIs (`crypto.subtle`, `URL`, `TextEncoder`).
8. **Migrations:** names `20261224000001_…` onward, never edit a migration after it is pushed, never edit historic
   migrations without asking Daniel (Task 1 gate).
9. **Do not drop** either `check_rate_limit` overload — `(text,int,int)` is used by many other functions.
10. **Stored permission value stays `'read'`** for existing keys; TypeScript maps `read → analytics:read`.
    `sentrisk-api` keeps working unchanged against `validate_api_key` v2 (extra column only).
11. Commit after each task (`git add <listed files>`; never `git add -A`). Never commit `.env`, keys or `supabase/.temp`.

## Deviations from spec

This plan intentionally differs from `docs/superpowers/specs/2026-12-06-mcp-architecture-design.md` in the points
below. Each is equal to or stricter than the spec; the spec text will be caught up separately.

- **G3 (§5.2):** the spec sets `search_path = ''` on `validate_api_key` and `log_api_usage`; this plan sets
  `search_path = public, pg_temp` on `log_api_usage` (Task 4). Both block search-path hijacking; `public, pg_temp`
  is what the function actually needs to resolve its own tables without schema-qualifying every reference.
- **G4 (§5.4):** the spec has the owner-facing read RPC as `SECURITY INVOKER`; this plan makes
  `get_mcp_recent_calls` (Task 6) `SECURITY DEFINER` with an explicit `auth.uid()` owner check, because the table
  it reads (`mcp_tool_calls`) is service-role-only with no policies — `INVOKER` could not read it at all.
- **G5 (§5.4):** the spec's outcome set is `ok|denied_permission|denied_site|rate_limited|error`; this plan adds
  `rate_limit_unavailable` and `invalid_input` (Task 6's CHECK, Task 7's `ErrorCode`) so a fail-closed infra error
  and a caller input error stay distinguishable from a real denial in the audit trail.
- **G6 (§5.1):** the spec's `ToolDef` carries `status` including `disabled` and the handler itself; this plan's
  `ToolMeta` (Task 7) has no `disabled` status (an unlisted tool is simply absent from `CATALOG`) and keeps handlers
  in `registry.ts`, not in the metadata, so `scripts/gen-mcp-docs.mjs` can import `catalog.ts` without pulling in
  every handler's dependencies.
- **G7 (§5.2):** the spec's `Principal` is `{kind, id, siteIds, permissions, rateLimit: {perHour}}` with
  `authenticate(req)`; this plan's `Principal` (Task 7/8) is `{keyId, primarySiteId, siteIds, permissions,
  rateLimit, expiresAt}` with `authenticate(req, client, now?)`, matching what `validate_api_key` v2 actually
  returns and allowing a fixed `now` in tests.
- **G8 (§5.6):** the spec's static rule rejects `.rpc(` calls without a `p_site_id` argument; this plan's static
  isolation test (Task 9 Step 6) bans `.rpc(` in tool handlers entirely — handlers reach data only through
  `ScopedDb`, which never calls `.rpc(`.
- **G9 (§10):** the spec's pipeline order (authenticate → authorize → rate → handler → audit) does not mention
  input validation; this plan's fixed order (Task 10) is **authenticate → authorize → consumeRateLimit →
  validateInput → handler → audit** — the rate-limit cost is charged before the input is validated, so a
  malformed call still consumes the caller's budget (Task 10 Step 1 test "invalid input is charged and audited").
  This is deliberate: cost is a function of the tool called, not of whether its arguments happen to be well-formed.
- **G10 (§12 Q2):** the spec leaves SQL-tool pricing (the `25¢` figure) an open question; Task 13 removes that
  cost text from the dashboard because `cortiq_execute_query` itself is removed in this plan (Plan 3 territory),
  not because a pricing decision was made.

## Review Focus

- Can any tool handler read a row of another site? (scoped-db, static isolation test, E2E cross-site test)
- Does every failure of auth/rate-limit infrastructure fail **closed** (503), never open?
- Are all new DB objects free of PUBLIC/anon/authenticated/foreign-role grants (pgTAP + PGlite)?
- Does any tool output contain session ids, element text, query strings, fragments or numeric path ids?
- Does an expired/inactive key get rejected *and* not have `last_used_at` touched?
- Do audit rows always carry the key's own `site_id`, never a site the caller asked for?
- Do `MCP_TOOL_COUNT`, SKILL.md and the dashboard list come only from the catalog?

## File map

| File | Status | Responsibility |
|---|---|---|
| `supabase/tests/fixtures/other-apps-grants.sql` | new | Aliased simulation of other apps' roles, default privileges, DEFINER fns |
| `supabase/tests/fixtures/mcp-synthetic.sql` | new | Synthetic users/sites/keys/rows with poison markers |
| `supabase/tests/database/mcp_*.test.sql` | new | pgTAP: grants, RLS, validate_api_key, rate buckets, audit |
| `scripts/mcp-test/inventory-grants.sql` | new | Read-only prod grant inventory (Daniel runs, output not committed) |
| `scripts/mcp-test/apply-fixtures.sh` | new | psql-apply fixtures to the local stack |
| `tests/mcp-e2e/*.test.mjs` | new | E2E against local `functions serve` |
| `.github/workflows/mcp-local-stack.yml` | new | CI: local stack + pgTAP + E2E |
| `tests/foundation/edge-harness.mjs` | modify | Add lt/lte/like/ilike/range/neq/is to `mockDatabase` |
| `supabase/.env.mcp-test` | new | Local-only `MCP_SITE_ALLOWLIST` (synthetic site ids) for the fail-closed server |
| `supabase/migrations/20261224000001_api_key_v2.sql` | new | validate_api_key v2, log_api_usage search_path, permission CHECK |
| `supabase/migrations/20261224000002_mcp_rate_buckets.sql` | new | Atomic per-key buckets |
| `supabase/migrations/20261224000003_mcp_tool_calls.sql` | new | Audit table, owner RPC, retention cron |
| `supabase/functions/_shared/mcp/{types,privacy,input,principal,rate-limit,audit,scoped-db,catalog,registry,pipeline}.ts` | new | Shared foundation |
| `supabase/functions/_shared/mcp/tools/{common,meta,traffic,engagement,forms,ai}.ts` | new | The 22 handlers, moved |
| `supabase/functions/mcp-server/index.ts` | rewrite | Thin JSON-RPC transport |
| `supabase/functions/public-api/index.ts` | modify | Shared auth + rate limit, fixed errors |
| `scripts/gen-mcp-docs.mjs` | new | Catalog → SKILL.md + `src/lib/mcp-tools.generated.ts` |
| `src/lib/mcp-tools.generated.ts` | generated | Tool groups + count for UI |
| `SKILL.md` | modify | Generated sections; execute_query removed |
| `src/components/dashboard/ApiKeyManager.tsx` | modify | Permissions + expiry |
| `src/components/dashboard/MCPServerConfig.tsx` | modify | Generated list + recent calls |
| `package.json` | modify | `test:mcp-e2e`, build `--check` |
| `docs/runbooks/mcp-plan1-rollout.md` | new | Deploy order, allowlist, verification |

---

## Task 1: Local test stack, fixtures and CI job (spec §9)

**Files:**
- Create: `supabase/tests/fixtures/other-apps-grants.sql`, `supabase/tests/fixtures/mcp-synthetic.sql`
- Create: `scripts/mcp-test/inventory-grants.sql`, `scripts/mcp-test/apply-fixtures.sh`
- Create: `tests/mcp-e2e/fixtures.mjs`, `tests/mcp-e2e/env.mjs`
- Create: `.github/workflows/mcp-local-stack.yml`
- Create: `supabase/.env.mcp-test`
- Modify: `package.json` (script `test:mcp-e2e`)
- Modify: `.github/workflows/foundation-tests.yml` (pin Node to 24 — see Step 6)

**Interfaces:** `tests/mcp-e2e/env.mjs` exports `E2E` (`{ apiUrl, serviceKey, dbUrl } | null`), `SKIP_REASON` (the
shared skip-reason string constant), `skip` (`SKIP_REASON`, or `false` when `E2E` is set), `mcpCall(key, body)`,
`call(key, name, args, id)` and `sql(query)`;
`fixtures.mjs` exports `KEYS` (plaintext synthetic keys), `KEY_IDS` (their uuids), `SITES` (fixed uuids) and
`POISON` (the leak markers).

- [ ] **Step 1: Gate — does the migration history replay from zero?**

Run (Docker running):
```bash
supabase start -x studio,imgproxy,logflare,vector
```
Expected: `Started supabase local development setup.` If a historic migration fails, **stop and ask Daniel** with the
failing file name and error — do not edit historic migrations (Global Constraint 8). Then record the PG major:
```bash
supabase db dump --local --schema-only 2>/dev/null | head -5
```
and compare with prod (`select version();` run by Daniel). If they differ, add `[db] major_version = <prod>` to
`supabase/config.toml` in this task.

Verify the env names the scripts use:
```bash
supabase status -o env
```
Expected to contain `API_URL=`, `DB_URL=`, `SERVICE_ROLE_KEY=`. If CLI 3.5 prints other names, adjust `apply-fixtures.sh`
and the workflow below to match and note it in the commit message.

- [ ] **Step 2: Write the read-only prod inventory query (Daniel runs it; output never committed)**

`scripts/mcp-test/inventory-grants.sql`:
```sql
-- Read-only. Daniel runs: psql "$PROD_DB_URL" -f scripts/mcp-test/inventory-grants.sql > ~/mcp-inventory.txt
-- The output names other apps' roles and schemas: keep it OUT of the repo. Use it to update the aliased fixture
-- (supabase/tests/fixtures/other-apps-grants.sql) with the same SHAPES under ext_app_N names.
\echo '== roles and memberships'
SELECT r.rolname, r.rolcanlogin, r.rolbypassrls, array_agg(m.rolname ORDER BY m.rolname) FILTER (WHERE m.rolname IS NOT NULL) AS member_of
FROM pg_roles r LEFT JOIN pg_auth_members am ON am.member = r.oid LEFT JOIN pg_roles m ON m.oid = am.roleid
WHERE r.rolname NOT LIKE 'pg\_%' GROUP BY 1,2,3 ORDER BY 1;
\echo '== default privileges'
SELECT pg_get_userbyid(d.defaclrole) AS owner, n.nspname, d.defaclobjtype, d.defaclacl
FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace ORDER BY 1,2,3;
\echo '== public-schema functions executable by PUBLIC (proacl NULL or grantee 0)'
SELECT p.oid::regprocedure, p.prosecdef
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0))
ORDER BY 1::text;
\echo '== SECURITY DEFINER functions in public'
SELECT p.oid::regprocedure, pg_get_userbyid(p.proowner), p.proconfig FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1::text;
\echo '== non-Supabase grantees on public tables'
SELECT c.relname, pg_get_userbyid(a.grantee) AS grantee, a.privilege_type
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p')
  AND pg_get_userbyid(a.grantee) NOT IN ('postgres','service_role','supabase_admin','anon','authenticated')
ORDER BY 1,2,3;
```

- [ ] **Step 3: Write the aliased other-apps fixture**

`supabase/tests/fixtures/other-apps-grants.sql`:
```sql
-- Simulates OTHER apps sharing this database (aliases only — never real names; see scripts/mcp-test/inventory-grants.sql).
-- Applied BEFORE the MCP migrations are re-run in CI so default privileges hit the new objects.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_1') THEN CREATE ROLE ext_app_1 NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_2') THEN CREATE ROLE ext_app_2 NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_reader') THEN CREATE ROLE ext_app_reader NOLOGIN; END IF;
END $$;
GRANT authenticated TO ext_app_2;                 -- a role that inherits authenticated
CREATE SCHEMA IF NOT EXISTS ext_app_1_data AUTHORIZATION ext_app_1;
-- Another app's migration owner set broad default privileges in public (the dangerous shape).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO ext_app_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
-- Another app's SECURITY DEFINER helper in public.
CREATE OR REPLACE FUNCTION public.ext_app_1_helper() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = ''
  AS $$ SELECT 1 $$;
```

- [ ] **Step 4: Write the synthetic seed with poison markers**

`supabase/tests/fixtures/mcp-synthetic.sql`:
```sql
-- Synthetic data only. Owners A and B; sites A1, A2 (owner A) and B1 (owner B). Keys are sha256 of the plaintexts in
-- tests/mcp-e2e/fixtures.mjs. Poison markers must never appear in tool output: sess-SECRET, TEXT-SECRET, email=,
-- #FRAG-SECRET, x%40y.z, ORDER-123456, MARKER-B (B's data must never appear for A's keys). The fragment and order
-- markers are deliberately distinctive (not bare 'frag'/'123456') so legitimate prose — e.g. "query strings or
-- fragments" in cortiq_describe_schema's own output — can never collide with them.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
VALUES ('00000000-0000-4000-a000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner-a@example.test', '', now(), now()),
       ('00000000-0000-4000-a000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner-b@example.test', '', now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sites (id, domain, site_name, tracking_id, user_id) VALUES
  ('00000000-0000-4000-b000-0000000000a1', 'a1.example.test', 'Site A1', 'trk-a1', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-b000-0000000000a2', 'a2.example.test', 'Site A2', 'trk-a2', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-b000-0000000000b1', 'b1.example.test', 'MARKER-B site', 'trk-b1', '00000000-0000-4000-a000-00000000000b')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.api_keys (id, site_id, key_hash, key_prefix, name, permissions, rate_limit, expires_at, is_active, created_by)
SELECT k.id::uuid, k.site::uuid, encode(sha256(convert_to(k.plain, 'UTF8')), 'hex'), left(k.plain, 12), k.name,
       k.perms::text[], k.rl, k.exp::timestamptz, k.active, '00000000-0000-4000-a000-00000000000a'
FROM (VALUES
  ('00000000-0000-4000-c000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_READ_0000000000000001', 'A1 read',     '{read}',           1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000002', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_NONE_0000000000000002', 'A1 none',     '{}',               1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000003', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_EXPD_0000000000000003', 'A1 expired',  '{read}',           1000, '2020-01-01T00:00:00Z',  true),
  ('00000000-0000-4000-c000-000000000004', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_INAC_0000000000000004', 'A1 inactive', '{read}',           1000, NULL,                    false),
  ('00000000-0000-4000-c000-000000000005', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM3_0000000000000005', 'A1 limit 3',  '{analytics:read}', 3,    NULL,                    true),
  ('00000000-0000-4000-c000-000000000006', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM5_0000000000000006', 'A1 limit 5',  '{analytics:read}', 5,    NULL,                    true),
  ('00000000-0000-4000-c000-000000000007', '00000000-0000-4000-b000-0000000000a2', 'ctq_test_A2_READ_0000000000000007', 'A2 read',     '{read}',           1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000008', '00000000-0000-4000-b000-0000000000b1', 'ctq_test_B1_READ_0000000000000008', 'B1 read',     '{read}',           1000, NULL,                    true)
) AS k(id, site, plain, name, perms, rl, exp, active)
ON CONFLICT (id) DO NOTHING;

-- Rows per site. B1 rows carry MARKER-B so any leak is visible in A's output.
INSERT INTO public.tracking_sessions (session_id, site_id)
SELECT s || '-sess-SECRET', site::uuid FROM (VALUES ('a1', '00000000-0000-4000-b000-0000000000a1'), ('a2', '00000000-0000-4000-b000-0000000000a2'), ('b1', '00000000-0000-4000-b000-0000000000b1')) v(s, site);
INSERT INTO public.page_views (session_id, site_id, url)
SELECT s || '-sess-SECRET', site::uuid, u FROM (VALUES
  ('a1', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/pricing?email=x%40y.z#FRAG-SECRET'),
  ('a1', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/orders/ORDER-123456'),
  ('a2', '00000000-0000-4000-b000-0000000000a2', 'https://a2.example.test/a2-only'),
  ('b1', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B')) v(s, site, u);
INSERT INTO public.ai_bot_traffic (bot_type, site_id, url)
VALUES ('GPTBot', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/docs?token=abc#FRAG-SECRET'),
       ('GPTBot', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B');
INSERT INTO public.ai_search_traffic (ai_platform, session_id, site_id, url)
VALUES ('chatgpt', 'a1-sess-SECRET', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/guide?email=x%40y.z'),
       ('chatgpt', 'b1-sess-SECRET', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B');
INSERT INTO public.link_click_counts (site_id, page_path, link_kind, link_key, link_label, device_type, day, click_count)
VALUES ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'link', 'partner.example.test/offer/ORDER-123456', 'TEXT-SECRET', 'desktop', current_date, 4),
       ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'button', 'TEXT-SECRET', 'TEXT-SECRET', 'desktop', current_date, 9),
       ('00000000-0000-4000-b000-0000000000b1', '/', 'link', 'MARKER-B.example.test/x', 'MARKER-B', 'desktop', current_date, 7);
```
If `supabase test db`/psql reports a NOT NULL violation for a column this list misses, add the column with a neutral
synthetic value — never drop the poison marker.

- [ ] **Step 5: Plaintext fixtures, env helper and apply script**

`tests/mcp-e2e/fixtures.mjs`:
```js
// Synthetic, local-only keys (seeded by supabase/tests/fixtures/mcp-synthetic.sql). Never valid anywhere else.
export const KEYS = {
  A1_READ: 'ctq_test_A1_READ_0000000000000001', A1_NONE: 'ctq_test_A1_NONE_0000000000000002',
  A1_EXPIRED: 'ctq_test_A1_EXPD_0000000000000003', A1_INACTIVE: 'ctq_test_A1_INAC_0000000000000004',
  A1_LIMIT3: 'ctq_test_A1_LIM3_0000000000000005', A1_LIMIT5: 'ctq_test_A1_LIM5_0000000000000006',
  A2_READ: 'ctq_test_A2_READ_0000000000000007', B1_READ: 'ctq_test_B1_READ_0000000000000008',
};
export const KEY_IDS = { A1_LIMIT5: '00000000-0000-4000-c000-000000000006', A1_EXPIRED: '00000000-0000-4000-c000-000000000003', A1_INACTIVE: '00000000-0000-4000-c000-000000000004' };
export const SITES = {
  A1: '00000000-0000-4000-b000-0000000000a1', A2: '00000000-0000-4000-b000-0000000000a2', B1: '00000000-0000-4000-b000-0000000000b1',
};
export const POISON = ['sess-SECRET', 'TEXT-SECRET', 'email=', 'FRAG-SECRET', 'x%40y.z', 'ORDER-123456', 'MARKER-B'];
```

`supabase/.env.mcp-test` (synthetic site ids only, matching `SITES` above — the rewritten server fails closed
without an allowlist, so local `functions serve` and CI both need this file):
```
MCP_SITE_ALLOWLIST=00000000-0000-4000-b000-0000000000a1,00000000-0000-4000-b000-0000000000a2,00000000-0000-4000-b000-0000000000b1
```

`tests/mcp-e2e/env.mjs`:
```js
// E2E runs only when the local stack is up: MCP_E2E_API_URL=http://127.0.0.1:54321 (supabase status -o env → API_URL).
import { execFileSync } from 'node:child_process';
const apiUrl = process.env.MCP_E2E_API_URL;
export const E2E = apiUrl ? { apiUrl, serviceKey: process.env.MCP_E2E_SERVICE_KEY, dbUrl: process.env.MCP_E2E_DB_URL } : null;
// Exported so Task 14's no-todo test can allow exactly this skip reason, instead of a hardcoded string that drifts.
export const SKIP_REASON = 'local stack not running (set MCP_E2E_API_URL)';
export const skip = E2E ? false : SKIP_REASON;

export async function mcpCall(key, body, fn = 'mcp-server') {
  const res = await fetch(`${E2E.apiUrl}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* raw */ }
  return { status: res.status, text, json };
}
export const call = (key, name, args = {}, id = 1) =>
  mcpCall(key, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

export function sql(query) {
  return execFileSync('psql', [E2E.dbUrl, '-tAc', query], { encoding: 'utf8' }).trim();
}
```

`scripts/mcp-test/apply-fixtures.sh`:
```bash
#!/usr/bin/env bash
# Applies the aliased other-apps fixture, re-applies the MCP migrations (so default privileges hit them) and seeds
# synthetic data. Local stack only — refuses any non-local DB URL.
set -euo pipefail
DB_URL="${DB_URL:-$(supabase status -o env | sed -n 's/^DB_URL="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')}"
case "$DB_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing non-local DB_URL" >&2; exit 1;; esac
psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/other-apps-grants.sql
for m in supabase/migrations/2026122400000*_*.sql; do
  [ -e "$m" ] && psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$m"
done
psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/fixtures/mcp-synthetic.sql
echo "fixtures applied"
```
Re-applying a migration is safe only because every Plan 1 migration is written idempotently (`CREATE OR REPLACE`,
`IF NOT EXISTS`, `DROP … IF EXISTS`); Tasks 4–6 keep that property and their pgTAP re-runs prove it.

`package.json` scripts: add `"test:mcp-e2e": "node --test tests/mcp-e2e/*.test.mjs"`.

- [ ] **Step 6: CI workflow**

`.github/workflows/mcp-local-stack.yml`:
```yaml
name: mcp-local-stack
on:
  pull_request:
    paths: ['supabase/**', 'tests/mcp-e2e/**', 'scripts/mcp-test/**', '.github/workflows/mcp-local-stack.yml']
  push:
    branches: [main]
    paths: ['supabase/**', 'tests/mcp-e2e/**', 'scripts/mcp-test/**', '.github/workflows/mcp-local-stack.yml']
permissions:
  contents: read
jobs:
  stack:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - uses: supabase/setup-cli@v1
        with: { version: 3.5.0 }
      - run: sudo apt-get update && sudo apt-get install -y postgresql-client
      - run: supabase start -x studio,imgproxy,logflare,vector
      - name: Export local env
        run: supabase status -o env | sed 's/"//g' >> "$GITHUB_ENV"
      - run: bash scripts/mcp-test/apply-fixtures.sh
      - run: supabase test db
      - name: Serve functions
        run: |
          supabase functions serve --no-verify-jwt --env-file supabase/.env.mcp-test > /tmp/functions.log 2>&1 &
          for i in $(seq 1 60); do curl -s -o /dev/null "$API_URL/functions/v1/mcp-server" && break; sleep 2; done
      - run: npm run test:mcp-e2e
        env:
          MCP_E2E_API_URL: ${{ env.API_URL }}
          MCP_E2E_SERVICE_KEY: ${{ env.SERVICE_ROLE_KEY }}
          MCP_E2E_DB_URL: ${{ env.DB_URL }}
      - if: failure()
        run: tail -200 /tmp/functions.log
```
No secrets are needed: everything runs against the ephemeral local stack.

The tech stack uses Node 24 `node --test` type stripping (Global Constraint — see Task 11's harness and Task 1's own
`test:mcp-e2e` script); the pre-existing `.github/workflows/foundation-tests.yml` still pins `node-version: '22'`
(line 19). Bump it to `24` in this step too, so both workflows run the same Node major:
```diff
-          node-version: '22'
+          node-version: '24'
```

- [ ] **Step 7: Run locally and commit**

```bash
bash scripts/mcp-test/apply-fixtures.sh
```
Expected: `fixtures applied`.
```bash
git add supabase/tests/fixtures scripts/mcp-test tests/mcp-e2e/fixtures.mjs tests/mcp-e2e/env.mjs supabase/.env.mcp-test .github/workflows/mcp-local-stack.yml .github/workflows/foundation-tests.yml package.json
git commit -m "test(mcp): local Supabase stack, aliased other-apps grants, synthetic fixtures, CI job"
```

---

## Task 2: Baseline suites against today's server (known gaps as todo)

**Files:**
- Create: `supabase/tests/database/mcp_baseline.test.sql`
- Create: `tests/mcp-e2e/isolation.test.mjs`, `tests/mcp-e2e/auth.test.mjs`

The point: the suite exists and runs green *before* the rewrite, with every gap the spec names marked `todo`. Later
tasks delete the `todo` markers; a marker that still exists at Task 14 fails the plan.

- [ ] **Step 1: pgTAP baseline**

`supabase/tests/database/mcp_baseline.test.sql`:
```sql
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(6);

-- Existing lock-down (20260923000003) holds.
SELECT ok(NOT has_function_privilege('anon', 'public.validate_api_key(text)', 'execute'), 'anon cannot validate keys');
SELECT ok(NOT has_function_privilege('authenticated', 'public.validate_api_key(text)', 'execute'), 'authenticated cannot validate keys');
SELECT ok(has_function_privilege('service_role', 'public.validate_api_key(text)', 'execute'), 'service_role validates keys');
SELECT ok(NOT has_table_privilege('anon', 'public.api_keys', 'select'), 'anon cannot read api_keys');

-- Known gaps (removed by Tasks 4 and 5).
SELECT todo_start('Task 4: expired keys still validate');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_EXPD_0000000000000003','UTF8')),'hex'))), 0, 'expired key returns no row');
SELECT todo_end();
SELECT todo_start('Task 5: consume_rate_limit does not exist yet');
SELECT has_function('public', 'consume_rate_limit', ARRAY['uuid','integer','integer'], 'consume_rate_limit exists');
SELECT todo_end();

SELECT * FROM finish();
ROLLBACK;
```

- [ ] **Step 2: E2E isolation baseline**

`tests/mcp-e2e/isolation.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skip, call, mcpCall } from './env.mjs';
import { KEYS, POISON } from './fixtures.mjs';

// Built per tool from its own inputSchema (not one fixed arg set): a schema's `required` list differs per tool
// (e.g. only cortiq_heatmap_grid needs `url`), and sending the wrong args would make a call return invalid_input —
// which would make every leak assertion below pass vacuously instead of actually checking the output.
function argsFor(tool) {
  const props = tool.inputSchema?.properties ?? {};
  const required = new Set(tool.inputSchema?.required ?? []);
  if (tool.name === 'cortiq_heatmap_grid') required.add('url'); // today's server checks this at runtime, not in the schema
  const args = { since: '2000-01-01', limit: 50 };
  for (const key of required) {
    if (key in args) continue;
    args[key] = props[key]?.type === 'string' ? '/pricing' : 1;
  }
  return args;
}

test('tools/list answers for a valid key', { skip }, async () => {
  const r = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(r.status, 200);
  assert.ok(r.json.result.tools.length >= 21);
});

test("A1's key never sees B1 data in any tool", { skip }, async () => {
  const list = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  for (const t of list.json.result.tools) {
    const r = await call(KEYS.A1_READ, t.name, argsFor(t));
    assert.ok(r.json?.result, `${t.name} did not return a result — args rejected? ${r.text.slice(0, 200)}`);
    assert.ok(!r.text.includes('MARKER-B'), `${t.name} leaked site B`);
    assert.ok(!r.text.includes('a2-only'), `${t.name} leaked site A2`);
  }
});

test('no tool output contains poison markers', { skip, todo: 'Task 9: urlPath + link_click_counts + describe_schema' }, async () => {
  const list = await mcpCall(KEYS.A1_READ, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  for (const t of list.json.result.tools) {
    const r = await call(KEYS.A1_READ, t.name, argsFor(t));
    assert.ok(r.json?.result, `${t.name} did not return a result — args rejected? ${r.text.slice(0, 200)}`);
    for (const p of POISON) assert.ok(!r.text.includes(p), `${t.name} output contains ${p}`);
  }
});

test('passing another site_id is denied, not silently ignored', { skip, todo: 'Task 10: authorize(site_id)' }, async () => {
  const r = await call(KEYS.A1_READ, 'cortiq_top_pages', { site_id: '00000000-0000-4000-b000-0000000000b1' });
  assert.equal(r.json.error.code, -32005);
});
```

`tests/mcp-e2e/auth.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skip, mcpCall, call } from './env.mjs';
import { KEYS } from './fixtures.mjs';

const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };

test('missing key → 401', { skip }, async () => {
  assert.equal((await mcpCall(null, ping)).status, 401);
});
test('unknown key → 401', { skip }, async () => {
  assert.equal((await mcpCall('ctq_test_UNKNOWN_00000000000000000', ping)).status, 401);
});
test('inactive key → 401', { skip }, async () => {
  assert.equal((await mcpCall(KEYS.A1_INACTIVE, ping)).status, 401);
});
test('expired key → 401', { skip, todo: 'Task 4/10: expiry' }, async () => {
  assert.equal((await mcpCall(KEYS.A1_EXPIRED, ping)).status, 401);
});
test('key without analytics:read cannot call tools', { skip, todo: 'Task 10: permissions' }, async () => {
  const r = await call(KEYS.A1_NONE, 'cortiq_top_pages', {});
  assert.equal(r.json.error.code, -32004);
});
test('internal errors do not leak messages', { skip, todo: 'Task 10: generic tool_failed' }, async () => {
  const r = await call(KEYS.A1_READ, 'cortiq_list_sites', {});
  assert.ok(!/column|relation|does not exist/i.test(r.text));
});
```

- [ ] **Step 3: Run**

```bash
supabase functions serve --no-verify-jwt --env-file supabase/.env.mcp-test   # separate terminal
supabase test db
MCP_E2E_API_URL=http://127.0.0.1:54321 MCP_E2E_DB_URL="$(supabase status -o env | sed -n 's/^DB_URL="\(.*\)"$/\1/p')" npm run test:mcp-e2e
```
Expected: pgTAP `ok` for 4 tests + 2 `# TODO`; E2E all pass or `# TODO`. If the cross-site test fails today, **stop**:
that is a live isolation bug — report to Daniel before continuing. `npm run test:foundation` still passes (E2E skipped
without env).

- [ ] **Step 4: Commit**

```bash
git add supabase/tests/database/mcp_baseline.test.sql tests/mcp-e2e/isolation.test.mjs tests/mcp-e2e/auth.test.mjs
git commit -m "test(mcp): baseline isolation/auth suites against current server, gaps marked todo"
```

---

## Task 3: Extend the edge harness query mock

**Files:**
- Modify: `tests/foundation/edge-harness.mjs` (`mockDatabase`)
- Create: `tests/foundation/edge-harness-mock.test.mjs`

**Interfaces:** `operation.filters` keeps recording `eq` as an array of `[column, value]` pairs (unchanged shape —
existing foundation tests read it that way). New: `operation.conditions` — array of `{ op, column, value }` for
every filter call including `eq`; `operation.range` — `[from, to]`. `lt/lte/gte/like/ilike/neq/is/in` return the
builder (`not`/`or` already exist in the harness as no-ops — nothing new there). When `mockDatabase(resolve)` is
called with no explicit second (`rpc`) argument, `client.rpc(name, args)` now also goes through `resolve` — it
calls `resolve({ rpc: name, args, type: 'rpc' })` and records the call, the same way a `.from()` operation does;
passing an explicit `rpc` function to `mockDatabase` keeps today's behaviour (that function answers directly and
nothing is recorded).

- [ ] **Step 1: Failing test**

`tests/foundation/edge-harness-mock.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';

test('mockDatabase records every filter kind and range', async () => {
  const ops = [];
  const { client } = mockDatabase((op) => { ops.push(op); return { data: [], error: null }; });
  await client.from('t').select('a').eq('site_id', 's1').lt('x', 5).lte('y', 6).gte('z', 1)
    .like('url', '/p%').ilike('u', '%a%').neq('k', 'v').is('d', null).in('id', [1]).range(0, 999);
  const op = ops[0];
  assert.deepEqual(Object.fromEntries(op.filters), { site_id: 's1' });
  assert.deepEqual(op.conditions.map((c) => c.op), ['eq', 'lt', 'lte', 'gte', 'like', 'ilike', 'neq', 'is', 'in']);
  assert.deepEqual(op.range, [0, 999]);
});

test('rpc with no explicit mockDatabase resolver routes through resolve and is recorded', async () => {
  const ops = [];
  const { client, calls } = mockDatabase((op) => { ops.push(op); return { data: 'ok', error: null }; });
  const res = await client.rpc('my_fn', { a: 1 });
  assert.deepEqual(res, { data: 'ok', error: null });
  assert.deepEqual(ops, [{ rpc: 'my_fn', args: { a: 1 }, type: 'rpc' }]);
  assert.deepEqual(calls, ops);
});

test('an explicit mockDatabase rpc argument is used directly and not recorded', async () => {
  const { client, calls } = mockDatabase(
    () => { throw new Error('resolve should not be called for rpc here'); },
    async () => ({ data: true, error: null }),
  );
  assert.deepEqual(await client.rpc('other_fn', {}), { data: true, error: null });
  assert.deepEqual(calls, []);
});
```

Run: `node --test tests/foundation/edge-harness-mock.test.mjs` → FAIL (`lt is not a function`).

- [ ] **Step 2: Implement**

In `mockDatabase`'s builder, keep every existing method and change/add (inside the object that has `eq`, using the
closure variable `operation` — not `this.operation`; every existing method in the harness closes over `operation`
and returns the closure variable `query`, never `this`):
```js
    conditions: [],
    _cond(op, column, value) { operation.conditions.push({ op, column, value }); return query; },
    eq(column, value) { operation.filters.push([column, value]); return this._cond('eq', column, value); },
    neq(column, value) { return this._cond('neq', column, value); },
    lt(column, value) { return this._cond('lt', column, value); },
    lte(column, value) { return this._cond('lte', column, value); },
    gte(column, value) { return this._cond('gte', column, value); },
    like(column, value) { return this._cond('like', column, value); },
    ilike(column, value) { return this._cond('ilike', column, value); },
    is(column, value) { return this._cond('is', column, value); },
    in(column, values) { return this._cond('in', column, values); },
    range(from, to) { operation.range = [from, to]; return query; },
```
and initialise `operation` with `conditions: []`. `operation.filters` stays an array of `[column, value]` pairs —
keep pushing pairs, do not turn it into an object, or the ~28 existing foundation tests that read `op.filters` as
pairs (`.find(([k]) => …)`, `.some(([k, v]) => …)`) break. Adapt the names to the existing builder shape (the
operation object is created in `from(table)`); do not change `then`, `single`, `maybeSingle` or how
`resolve(operation)` is called.

Also change `mockDatabase`'s `rpc` default: today's default `rpc = async () => ({ data: true, error: null })` never
touches `resolve` or `calls`. Keep that behaviour when the caller passes an explicit `rpc` argument, but when no
`rpc` argument is given, make the default `rpc(name, args)` call `resolve({ rpc: name, args, type: 'rpc' })`, push
that object to `calls`, and return its result — mirroring how `then()` already does this for table operations.

- [ ] **Step 3: Verify nothing regressed**

```bash
node --test tests/foundation/edge-harness-mock.test.mjs
npm run test:foundation
```
Expected: both PASS (all existing edge tests unchanged).

- [ ] **Step 4: Commit**

```bash
git add tests/foundation/edge-harness.mjs tests/foundation/edge-harness-mock.test.mjs
git commit -m "test(harness): record lt/lte/like/ilike/neq/is/in conditions and range in mockDatabase"
```

---

## Task 4: Migration — `validate_api_key` v2, `log_api_usage` search_path, permission CHECK (spec §5.1, G1/G2)

**Files:**
- Create: `supabase/migrations/20261224000001_api_key_v2.sql`
- Create: `tests/foundation/mcp-api-key-v2.test.mjs`
- Create: `supabase/tests/database/mcp_api_key_v2.test.sql`
- Modify: `supabase/tests/database/mcp_baseline.test.sql` (remove the Task 4 todo)

**Interfaces:** `public.validate_api_key(p_key_hash text) RETURNS TABLE(api_key_id uuid, company_id uuid, site_id
uuid, permissions text[], rate_limit integer, expires_at timestamptz)` — returns a row (and touches `last_used_at`)
only for `is_active IS TRUE AND (expires_at IS NULL OR expires_at > now())`. `sentrisk-api` reads only
`api_key_id/site_id/permissions` and keeps working.

- [ ] **Step 1: Failing PGlite test**

`tests/foundation/mcp-api-key-v2.test.mjs`:
```js
// 20261224000001: validate_api_key v2 rejects expired/inactive keys without touching them, keeps the lock-down
// against PUBLIC, anon, authenticated and roles given privileges by OTHER apps' default privileges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const MIGRATION = '../../supabase/migrations/20261224000001_api_key_v2.sql';
const h = (k) => `encode(sha256(convert_to('${k}','UTF8')),'hex')`;

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE TABLE public.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid NOT NULL, key_hash text UNIQUE,
      permissions text[] DEFAULT '{read}', rate_limit integer DEFAULT 1000, last_used_at timestamptz,
      expires_at timestamptz, is_active boolean DEFAULT true);
    CREATE TABLE public.api_key_usage (api_key_id uuid, endpoint text, method text, status_code int,
      response_time_ms int, request_ip text, user_agent text);
    CREATE FUNCTION public.validate_api_key(p_key_hash text) RETURNS TABLE(api_key_id uuid, company_id uuid,
      site_id uuid, permissions text[], rate_limit integer) LANGUAGE sql SECURITY DEFINER AS $$ SELECT null::uuid, null::uuid, null::uuid, null::text[], 0 $$;
    CREATE FUNCTION public.log_api_usage(p_api_key_id uuid, p_endpoint text, p_method text, p_status_code integer,
      p_response_time_ms integer, p_request_ip text, p_user_agent text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
      AS $$ BEGIN INSERT INTO api_key_usage VALUES (p_api_key_id, p_endpoint, p_method, p_status_code, p_response_time_ms, p_request_ip, p_user_agent); END $$;
    INSERT INTO public.api_keys (id, site_id, key_hash, expires_at, is_active) VALUES
      ('00000000-0000-4000-c000-000000000001', gen_random_uuid(), ${h('ok')}, NULL, true),
      ('00000000-0000-4000-c000-000000000002', gen_random_uuid(), ${h('expired')}, now() - interval '1 day', true),
      ('00000000-0000-4000-c000-000000000003', gen_random_uuid(), ${h('inactive')}, NULL, false),
      ('00000000-0000-4000-c000-000000000004', gen_random_uuid(), ${h('nullactive')}, NULL, NULL);
  `);
  await db.exec(read(MIGRATION));
  await db.exec(read(MIGRATION)); // idempotent: apply-fixtures.sh re-runs it
  return db;
}

test('only active, unexpired keys validate; others are not touched', async () => {
  const db = await setup();
  const count = async (k) => (await db.query(`SELECT count(*)::int AS n FROM public.validate_api_key(${h(k)})`)).rows[0].n;
  assert.equal(await count('ok'), 1);
  assert.equal(await count('expired'), 0);
  assert.equal(await count('inactive'), 0);
  assert.equal(await count('nullactive'), 0);
  const { rows } = await db.query(`SELECT id, last_used_at IS NOT NULL AS touched FROM public.api_keys ORDER BY id`);
  assert.deepEqual(rows.map((r) => r.touched), [true, false, false, false]);
  const cols = (await db.query(`SELECT * FROM public.validate_api_key(${h('ok')})`)).fields.map((f) => f.name);
  assert.deepEqual(cols, ['api_key_id', 'company_id', 'site_id', 'permissions', 'rate_limit', 'expires_at']);
});

test('grants: only service_role executes; foreign default privileges are revoked', async () => {
  const db = await setup();
  for (const fn of ['public.validate_api_key(text)', 'public.log_api_usage(uuid,text,text,integer,integer,text,text)']) {
    const { rows } = await db.query(`
      SELECT r, has_function_privilege(r, '${fn}', 'execute') AS ok
      FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
    assert.deepEqual(rows, [
      { r: 'anon', ok: false }, { r: 'authenticated', ok: false },
      { r: 'ext_app_reader', ok: false }, { r: 'service_role', ok: true },
    ], fn);
  }
});

test('permissions CHECK accepts known values and rejects sql:execute', async () => {
  const db = await setup();
  await db.exec(`UPDATE public.api_keys SET permissions = '{read,analytics:read,ga4:read}' WHERE is_active`);
  await assert.rejects(db.exec(`UPDATE public.api_keys SET permissions = '{sql:execute}' WHERE is_active`), /api_keys_permissions_known/);
  await assert.rejects(db.exec(`UPDATE public.api_keys SET permissions = '{admin}' WHERE is_active`), /api_keys_permissions_known/);
});
```
Run: `node --test tests/foundation/mcp-api-key-v2.test.mjs` → FAIL (`ENOENT` migration).

- [ ] **Step 2: Write the migration**

`supabase/migrations/20261224000001_api_key_v2.sql`:
```sql
-- MCP plan 1 (spec 2026-12-06 §5.1): validate_api_key v2.
-- * Returns (and touches last_used_at for) only active, unexpired keys — before: any matching hash, expired included.
-- * Returns expires_at so the edge code can double-check.
-- * search_path '' + fully qualified names. DROP+CREATE loses grants (20260923000003), so they are set again below.
-- * permissions limited to known values; 'sql:execute' is deliberately absent until plan 3 adds its guard.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it on the local stack.

DROP FUNCTION IF EXISTS public.validate_api_key(text);
CREATE FUNCTION public.validate_api_key(p_key_hash text)
RETURNS TABLE(api_key_id uuid, company_id uuid, site_id uuid, permissions text[], rate_limit integer, expires_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH hit AS (
    UPDATE public.api_keys k
       SET last_used_at = now()
     WHERE k.key_hash = p_key_hash
       AND k.is_active IS TRUE
       AND (k.expires_at IS NULL OR k.expires_at > now())
    RETURNING k.id, k.company_id, k.site_id, k.permissions, k.rate_limit, k.expires_at
  )
  SELECT hit.id, hit.company_id, hit.site_id, hit.permissions, hit.rate_limit, hit.expires_at FROM hit;
$$;

-- log_api_usage keeps its body; it gets a fixed search_path (it had none).
ALTER FUNCTION public.log_api_usage(uuid, text, text, integer, integer, text, text) SET search_path = public, pg_temp;

ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_permissions_known;
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_permissions_known
  CHECK (permissions <@ ARRAY['read', 'analytics:read', 'ga4:read']::text[]);

-- Grants: PUBLIC, anon, authenticated and every other grantee (other apps' default privileges) out; service_role in.
DO $$
DECLARE f regprocedure; r record;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.validate_api_key(text)'::regprocedure,
                           'public.log_api_usage(uuid,text,text,integer,integer,text,text)'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g
               FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = f AND a.grantee <> 0
                AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
```
The owner role is excluded by name (`postgres`); if the function owner differs on the local stack, the pgTAP test
below shows it and the exclusion list gets that owner.

- [ ] **Step 3: PGlite passes**

`node --test tests/foundation/mcp-api-key-v2.test.mjs` → PASS (3 tests).

- [ ] **Step 4: pgTAP on the local stack (real roles + other-apps fixture)**

`supabase/tests/database/mcp_api_key_v2.test.sql`:
```sql
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(7);
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_EXPD_0000000000000003','UTF8')),'hex'))), 0, 'expired');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_INAC_0000000000000004','UTF8')),'hex'))), 0, 'inactive');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_READ_0000000000000001','UTF8')),'hex'))), 1, 'valid');
SELECT ok((SELECT last_used_at IS NULL FROM public.api_keys WHERE id = '00000000-0000-4000-c000-000000000003'), 'expired key not touched');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.validate_api_key(text)'::regprocedure), 'no PUBLIC execute');
SELECT ok(NOT has_function_privilege('ext_app_reader', 'public.validate_api_key(text)', 'execute'), 'other-app role revoked');
SELECT ok(NOT has_function_privilege('ext_app_2', 'public.validate_api_key(text)', 'execute'), 'member of authenticated revoked');
SELECT * FROM finish();
ROLLBACK;
```
In `mcp_baseline.test.sql` delete the `todo_start('Task 4…')`/`todo_end()` pair around the expired-key assertion.

Run:
```bash
bash scripts/mcp-test/apply-fixtures.sh && supabase test db
```
Expected: all pass, Task 5 todo still listed.

- [ ] **Step 5: Run the full foundation suite and commit**

```bash
npm run test:foundation
git add supabase/migrations/20261224000001_api_key_v2.sql tests/foundation/mcp-api-key-v2.test.mjs supabase/tests/database/mcp_api_key_v2.test.sql supabase/tests/database/mcp_baseline.test.sql
git commit -m "feat(db): validate_api_key v2 — active/unexpired only, expires_at, permission CHECK, re-locked grants"
```

---

## Task 5: Migration — atomic rate buckets (spec §5.3, G3)

**Files:**
- Create: `supabase/migrations/20261224000002_mcp_rate_buckets.sql`
- Create: `tests/foundation/mcp-rate-buckets.test.mjs`, `supabase/tests/database/mcp_rate_buckets.test.sql`
- Create: `tests/mcp-e2e/rate-limit.test.mjs`
- Modify: `supabase/tests/database/mcp_baseline.test.sql` (remove the Task 5 todo)

**Interfaces:** `public.consume_rate_limit(p_api_key_id uuid, p_cost integer, p_limit integer) RETURNS boolean` —
fixed 1-hour window (`date_trunc('hour', now())`); `true` = allowed and charged; `false` = would exceed, **not**
charged (so a flood of denied calls does not extend the lock-out). Raises `22023` on invalid args. Service role only.

- [ ] **Step 1: Failing PGlite test**

`tests/foundation/mcp-rate-buckets.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const KEY = '00000000-0000-4000-c000-000000000001';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE TABLE public.api_keys (id uuid PRIMARY KEY);
    INSERT INTO public.api_keys VALUES ('${KEY}');`);
  const m = read('../../supabase/migrations/20261224000002_mcp_rate_buckets.sql');
  await db.exec(m); await db.exec(m);
  return db;
}
const consume = async (db, cost, limit) =>
  (await db.query(`SELECT public.consume_rate_limit('${KEY}', ${cost}, ${limit}) AS ok`)).rows[0].ok;

test('charges cost until the limit; denied calls are not charged', async () => {
  const db = await setup();
  assert.equal(await consume(db, 2, 5), true);
  assert.equal(await consume(db, 3, 5), true);
  assert.equal(await consume(db, 1, 5), false);
  assert.equal((await db.query(`SELECT used FROM public.mcp_rate_buckets`)).rows[0].used, 5);
  assert.equal(await consume(db, 6, 5), false, 'first call larger than the limit');
});

test('invalid arguments raise', async () => {
  const db = await setup();
  for (const [c, l] of [[0, 5], [-1, 5], [1, 0], [1001, 5000]]) {
    await assert.rejects(db.query(`SELECT public.consume_rate_limit('${KEY}', ${c}, ${l})`), /invalid rate limit/);
  }
});

test('grants: service_role only; RLS on; foreign defaults revoked', async () => {
  const db = await setup();
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, 'public.consume_rate_limit(uuid,integer,integer)', 'execute') AS fn,
              has_table_privilege(r, 'public.mcp_rate_buckets', 'select') AS tbl
    FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', fn: false, tbl: false }, { r: 'authenticated', fn: false, tbl: false },
    { r: 'ext_app_reader', fn: false, tbl: false }, { r: 'service_role', fn: true, tbl: true },
  ]);
  const rls = (await db.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass`)).rows[0];
  assert.equal(rls.relrowsecurity, true);
});
```
Run → FAIL (ENOENT).

- [ ] **Step 2: Write the migration**

`supabase/migrations/20261224000002_mcp_rate_buckets.sql`:
```sql
-- MCP plan 1 (spec 2026-12-06 §5.3): atomic, fail-closed rate limit. One statement charges the bucket; concurrent
-- calls serialise on the row lock, so no overshoot. Denied calls are not charged. Fixed 1-hour window.
-- check_rate_limit (both overloads) stays: other functions use it.

CREATE TABLE IF NOT EXISTS public.mcp_rate_buckets (
  api_key_id   uuid        NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  used         integer     NOT NULL CHECK (used >= 0),
  PRIMARY KEY (api_key_id, window_start)
);
ALTER TABLE public.mcp_rate_buckets ENABLE ROW LEVEL SECURITY;  -- no policies: service role only

CREATE OR REPLACE FUNCTION public.consume_rate_limit(p_api_key_id uuid, p_cost integer, p_limit integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_used integer;
BEGIN
  IF p_api_key_id IS NULL OR p_cost IS NULL OR p_cost < 1 OR p_cost > 1000
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
    RAISE EXCEPTION 'invalid rate limit arguments' USING ERRCODE = '22023';
  END IF;
  IF p_cost > p_limit THEN
    RETURN false;
  END IF;
  INSERT INTO public.mcp_rate_buckets AS b (api_key_id, window_start, used)
  VALUES (p_api_key_id, date_trunc('hour', now()), p_cost)
  ON CONFLICT (api_key_id, window_start)
    DO UPDATE SET used = b.used + EXCLUDED.used
    WHERE b.used + EXCLUDED.used <= p_limit
  RETURNING b.used INTO v_used;
  RETURN FOUND;
END $$;

DO $$
DECLARE r record;
BEGIN
  REVOKE ALL ON TABLE public.mcp_rate_buckets FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
  FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g FROM pg_class c, aclexplode(c.relacl) a
            WHERE c.oid = 'public.mcp_rate_buckets'::regclass AND a.grantee <> 0
              AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.mcp_rate_buckets FROM %I', r.g);
  END LOOP;
  FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure AND a.grantee <> 0
              AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, integer, integer) FROM %I', r.g);
  END LOOP;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_rate_buckets TO service_role;
  GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, integer, integer) TO service_role;
END $$;
```
`RETURN FOUND` after `INSERT … RETURNING INTO`: true when a row was inserted or updated, false when the conflict
`WHERE` rejected the update.

- [ ] **Step 3: PGlite passes** — `node --test tests/foundation/mcp-rate-buckets.test.mjs` → PASS.

- [ ] **Step 4: pgTAP + concurrency E2E (PGlite is single-connection, so concurrency runs on the stack)**

`supabase/tests/database/mcp_rate_buckets.test.sql`:
```sql
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(6);
SELECT ok(NOT has_table_privilege('ext_app_reader', 'public.mcp_rate_buckets', 'select'), 'other-app default SELECT revoked');
SELECT ok(NOT has_table_privilege('ext_app_2', 'public.mcp_rate_buckets', 'select'), 'authenticated member has no SELECT');
SELECT ok(NOT has_function_privilege('authenticated', 'public.consume_rate_limit(uuid,integer,integer)', 'execute'), 'authenticated cannot consume');
SELECT is(public.consume_rate_limit('00000000-0000-4000-c000-000000000005', 3, 3), true, 'charge to the limit');
-- Same effective-grant inventory as Task 4 (G2): PUBLIC must not appear in the ACL at all, not just the roles above.
SELECT ok((SELECT relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0)
           FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass), 'no PUBLIC table privilege');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure), 'no PUBLIC execute');
SELECT * FROM finish();
ROLLBACK;
```
Remove the Task 5 `todo_start/todo_end` pair from `mcp_baseline.test.sql`.

`tests/mcp-e2e/rate-limit.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { E2E, skip, sql } from './env.mjs';
import { KEY_IDS } from './fixtures.mjs';

test('50 concurrent consumes against limit 5 allow exactly 5', { skip }, async () => {
  sql(`DELETE FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`);
  const one = () => fetch(`${E2E.apiUrl}/rest/v1/rpc/consume_rate_limit`, {
    method: 'POST',
    headers: { apikey: E2E.serviceKey, Authorization: `Bearer ${E2E.serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_api_key_id: KEY_IDS.A1_LIMIT5, p_cost: 1, p_limit: 5 }),
  }).then((r) => r.json());
  const results = await Promise.all(Array.from({ length: 50 }, one));
  assert.equal(results.filter((x) => x === true).length, 5);
  assert.equal(sql(`SELECT used FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`), '5');
});
```

Run:
```bash
bash scripts/mcp-test/apply-fixtures.sh && supabase test db && npm run test:mcp-e2e
npm run test:foundation
```
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261224000002_mcp_rate_buckets.sql tests/foundation/mcp-rate-buckets.test.mjs supabase/tests/database/mcp_rate_buckets.test.sql supabase/tests/database/mcp_baseline.test.sql tests/mcp-e2e/rate-limit.test.mjs
git commit -m "feat(db): atomic per-key MCP rate buckets with consume_rate_limit"
```

---

## Task 6: Migration — audit table, owner read RPC, retention (spec §5.4)

**Files:**
- Create: `supabase/migrations/20261224000003_mcp_tool_calls.sql`
- Create: `tests/foundation/mcp-tool-calls.test.mjs`, `supabase/tests/database/mcp_tool_calls.test.sql`

**Interfaces:**
- Table `public.mcp_tool_calls(id bigint identity, api_key_id uuid → api_keys ON DELETE SET NULL, site_id uuid NOT NULL
  → sites ON DELETE CASCADE, tool text, permission text, outcome text, cost_units int, duration_ms int,
  rows_returned int, bytes_returned int, created_at timestamptz)`. Service role only, RLS on, no policies.
- `public.get_mcp_recent_calls(p_site_id uuid, p_limit integer DEFAULT 50) RETURNS TABLE(created_at timestamptz, tool
  text, outcome text, key_prefix text, duration_ms integer, rows_returned integer)` — **SECURITY DEFINER with an
  explicit owner check** (`sites.user_id = auth.uid()`, else `42501`); granted to `authenticated` only. (Spec §5.4
  says SECURITY INVOKER, which cannot read a service-role-only table — see gaps.)
- `public.mcp_retention() RETURNS integer` — audit rows > 400 days, buckets older than 2 hours; hourly cron.

`outcome` values: `ok, denied_permission, denied_site, rate_limited, rate_limit_unavailable, invalid_input, error`.

- [ ] **Step 1: Failing PGlite test**

`tests/foundation/mcp-tool-calls.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const A = '00000000-0000-4000-a000-00000000000a', B = '00000000-0000-4000-a000-00000000000b';
const SA = '00000000-0000-4000-b000-0000000000a1', SB = '00000000-0000-4000-b000-0000000000b1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.api_keys (id uuid PRIMARY KEY, key_prefix text);
    CREATE TABLE public.mcp_rate_buckets (api_key_id uuid, window_start timestamptz, used int);
    INSERT INTO public.sites VALUES ('${SA}', '${A}'), ('${SB}', '${B}');
    INSERT INTO public.api_keys VALUES ('00000000-0000-4000-c000-000000000001', 'ctq_test_A1');`);
  const m = read('../../supabase/migrations/20261224000003_mcp_tool_calls.sql');
  await db.exec(m); await db.exec(m);
  await db.exec(`
    INSERT INTO public.mcp_tool_calls (api_key_id, site_id, tool, permission, outcome, cost_units, duration_ms, rows_returned, bytes_returned)
    VALUES ('00000000-0000-4000-c000-000000000001', '${SA}', 'cortiq_top_pages', 'analytics:read', 'ok', 1, 12, 3, 200),
           (NULL, '${SB}', 'cortiq_top_pages', 'analytics:read', 'ok', 1, 9, 1, 50);`);
  return db;
}
const asUser = async (db, uid, q) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await db.query(q); } finally { await db.exec('RESET ROLE'); }
};

test('owner reads own site calls with key prefix; not another owner\'s', async () => {
  const db = await setup();
  const own = await asUser(db, A, `SELECT tool, outcome, key_prefix FROM public.get_mcp_recent_calls('${SA}', 10)`);
  assert.deepEqual(own.rows, [{ tool: 'cortiq_top_pages', outcome: 'ok', key_prefix: 'ctq_test_A1' }]);
  await assert.rejects(asUser(db, A, `SELECT * FROM public.get_mcp_recent_calls('${SB}', 10)`), /not allowed/);
});

test('authenticated cannot read the table directly; anon cannot call the RPC', async () => {
  const db = await setup();
  await assert.rejects(asUser(db, A, `SELECT * FROM public.mcp_tool_calls`), /permission denied/);
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, 'public.get_mcp_recent_calls(uuid,integer)', 'execute') AS rpc,
              has_function_privilege(r, 'public.mcp_retention()', 'execute') AS ret,
              has_table_privilege(r, 'public.mcp_tool_calls', 'select') AS tbl
    FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', rpc: false, ret: false, tbl: false },
    { r: 'authenticated', rpc: true, ret: false, tbl: false },
    { r: 'ext_app_reader', rpc: false, ret: false, tbl: false },
    { r: 'service_role', rpc: false, ret: true, tbl: true },
  ]);
});

test('CHECKs reject unknown outcome and odd tool names', async () => {
  const db = await setup();
  await assert.rejects(db.exec(`INSERT INTO public.mcp_tool_calls (site_id, tool, outcome) VALUES ('${SA}', 'cortiq_x', 'maybe')`));
  await assert.rejects(db.exec(`INSERT INTO public.mcp_tool_calls (site_id, tool, outcome) VALUES ('${SA}', 'DROP TABLE', 'ok')`));
});

test('retention deletes audit rows past 400 days', async () => {
  const db = await setup();
  await db.exec(`UPDATE public.mcp_tool_calls SET created_at = now() - interval '401 days' WHERE site_id = '${SB}'`);
  await db.query(`SELECT public.mcp_retention()`);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.mcp_tool_calls`)).rows[0].n, 1);
});
```
Run → FAIL (ENOENT).

- [ ] **Step 2: Write the migration**

`supabase/migrations/20261224000003_mcp_tool_calls.sql`:
```sql
-- MCP plan 1 (spec 2026-12-06 §5.4): one audit row per tools/call. No arguments, no output, no IP — only what was
-- called, by which key, for which (own) site, and how it ended. Service role writes; owners read through
-- get_mcp_recent_calls (SECURITY DEFINER + explicit owner check, because the table has no policies).
-- Retention: 400 days (audit), 2 hours (rate buckets). Idempotent.

CREATE TABLE IF NOT EXISTS public.mcp_tool_calls (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  api_key_id     uuid        REFERENCES public.api_keys(id) ON DELETE SET NULL,
  site_id        uuid        NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  tool           text        NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{1,63}$'),
  permission     text        CHECK (permission IN ('analytics:read', 'ga4:read', 'sql:execute')),
  outcome        text        NOT NULL CHECK (outcome IN ('ok', 'denied_permission', 'denied_site', 'rate_limited',
                                                         'rate_limit_unavailable', 'invalid_input', 'error')),
  cost_units     integer     NOT NULL DEFAULT 1 CHECK (cost_units BETWEEN 0 AND 1000),
  duration_ms    integer     CHECK (duration_ms >= 0),
  rows_returned  integer     CHECK (rows_returned >= 0),
  bytes_returned integer     CHECK (bytes_returned >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_site_created_idx ON public.mcp_tool_calls (site_id, created_at DESC);
ALTER TABLE public.mcp_tool_calls ENABLE ROW LEVEL SECURITY;  -- no policies

CREATE OR REPLACE FUNCTION public.get_mcp_recent_calls(p_site_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE(created_at timestamptz, tool text, outcome text, key_prefix text, duration_ms integer, rows_returned integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sites s WHERE s.id = p_site_id AND s.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.created_at, c.tool, c.outcome, k.key_prefix, c.duration_ms, c.rows_returned
      FROM public.mcp_tool_calls c
      LEFT JOIN public.api_keys k ON k.id = c.api_key_id
     WHERE c.site_id = p_site_id
     ORDER BY c.created_at DESC
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
END $$;

CREATE OR REPLACE FUNCTION public.mcp_retention()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE n integer; m integer;
BEGIN
  DELETE FROM public.mcp_tool_calls WHERE created_at < now() - interval '400 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.mcp_rate_buckets WHERE window_start < now() - interval '2 hours';
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END $$;

DO $$
DECLARE r record; f regprocedure;
BEGIN
  REVOKE ALL ON TABLE public.mcp_tool_calls FROM PUBLIC, anon, authenticated;
  FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g FROM pg_class c, aclexplode(c.relacl) a
            WHERE c.oid = 'public.mcp_tool_calls'::regclass AND a.grantee <> 0
              AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.mcp_tool_calls FROM %I', r.g);
  END LOOP;
  GRANT SELECT, INSERT, DELETE ON TABLE public.mcp_tool_calls TO service_role;

  FOREACH f IN ARRAY ARRAY['public.get_mcp_recent_calls(uuid,integer)'::regprocedure,
                           'public.mcp_retention()'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = f AND a.grantee <> 0
                AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
    END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION public.get_mcp_recent_calls(uuid, integer) FROM service_role;
  GRANT EXECUTE ON FUNCTION public.get_mcp_recent_calls(uuid, integer) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.mcp_retention() TO service_role;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('mcp-retention', '17 * * * *', 'SELECT public.mcp_retention()');
  END IF;
END $$;
```
`GRANT authenticated TO ext_app_2` in the fixture means `ext_app_2` *can* call `get_mcp_recent_calls` — that is fine
because the owner check uses `auth.uid()`, which is NULL for a direct DB login; pgTAP asserts it raises.

- [ ] **Step 3: PGlite passes** — `node --test tests/foundation/mcp-tool-calls.test.mjs` → PASS (4 tests).

- [ ] **Step 4: pgTAP**

`supabase/tests/database/mcp_tool_calls.test.sql`:
```sql
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(7);
SELECT ok(NOT has_table_privilege('ext_app_reader', 'public.mcp_tool_calls', 'select'), 'other-app default SELECT revoked');
SELECT ok(NOT has_table_privilege('authenticated', 'public.mcp_tool_calls', 'select'), 'authenticated cannot read table');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_tool_calls'::regclass), 'RLS on');
-- Same effective-grant inventory as Task 4 (G2): PUBLIC must not appear in the ACL at all.
SELECT ok((SELECT relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0)
           FROM pg_class WHERE oid = 'public.mcp_tool_calls'::regclass), 'no PUBLIC table privilege');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.get_mcp_recent_calls(uuid,integer)'::regprocedure), 'no PUBLIC execute on recent-calls RPC');
SET LOCAL ROLE ext_app_2;
SELECT throws_ok($$ SELECT * FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 10) $$, '42501', NULL, 'no auth.uid → refused');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000b', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 10) $$, '42501', NULL, 'owner B cannot read site A1');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
```
Run: `bash scripts/mcp-test/apply-fixtures.sh && supabase test db` → PASS. Then `npm run test:foundation` → PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261224000003_mcp_tool_calls.sql tests/foundation/mcp-tool-calls.test.mjs supabase/tests/database/mcp_tool_calls.test.sql
git commit -m "feat(db): mcp_tool_calls audit, owner-checked recent-calls RPC, hourly retention"
```

---

## Task 7: `_shared/mcp` types, output privacy and input validation (spec §5.5, §8)

**Files:**
- Create: `supabase/functions/_shared/mcp/types.ts`, `privacy.ts`, `input.ts`
- Create: `tests/foundation/mcp-privacy-input.test.mjs`

**Interfaces:**
- `types.ts`: `Permission`, `DataClass`, `ErrorCode`, `PropSchema`, `ObjectSchema`, `ToolMeta`, `Principal`,
  `DbClient`, `ScopedDb`, `ToolContext`, `ToolHandler` (exact definitions below).
- `privacy.ts`: `urlPath(raw: unknown): string`, `linkTarget(key: unknown): string | null`,
  `likePrefix(s: string): string`, `ERRORS: Record<ErrorCode, { http: number; rpc: number; message: string }>`.
- `input.ts`: `validateInput(schema: ObjectSchema, input: unknown): { ok: true; value: Record<string, unknown> } |
  { ok: false; message: string }`.

- [ ] **Step 1: Failing tests**

`tests/foundation/mcp-privacy-input.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urlPath, linkTarget, likePrefix, ERRORS } from '../../supabase/functions/_shared/mcp/privacy.ts';
import { validateInput } from '../../supabase/functions/_shared/mcp/input.ts';

test('urlPath keeps only a masked path', () => {
  assert.equal(urlPath('https://a.example.test/pricing?email=x%40y.z#frag'), '/pricing');
  assert.equal(urlPath('https://a.example.test/orders/123456/'), '/orders/:id');
  assert.equal(urlPath('/u/someone@example.test'), '/u/:id');
  assert.equal(urlPath('not a url at all'), '/not%20a%20url%20at%20all');
  assert.equal(urlPath(null), '/');
  assert.equal(urlPath(''), '/');
});

test('linkTarget keeps host and masked path, drops query', () => {
  assert.equal(linkTarget('partner.example.test/offer/123456?ref=abc'), 'partner.example.test/offer/:id');
  assert.equal(linkTarget('partner.example.test'), 'partner.example.test/');
  assert.equal(linkTarget(''), null);
  assert.equal(linkTarget('http://[bad'), null);
});

test('likePrefix escapes LIKE wildcards', () => {
  assert.equal(likePrefix('/a_b%c\\'), '/a\\_b\\%c\\\\%');
});

test('every error code has a generic message', () => {
  for (const [code, e] of Object.entries(ERRORS)) {
    assert.ok(e.message.length > 0 && !/column|relation|sql/i.test(e.message), code);
    assert.ok(Number.isInteger(e.http) && Number.isInteger(e.rpc), code);
  }
});

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['url'],
  properties: {
    url: { type: 'string', maxLength: 10 },
    since: { type: 'string', format: 'date' },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
    device_type: { type: 'string', enum: ['desktop', 'mobile', 'tablet'] },
  },
};

test('validateInput accepts valid input and rejects the rest with a generic message', () => {
  assert.deepEqual(validateInput(SCHEMA, { url: '/x', limit: 5 }), { ok: true, value: { url: '/x', limit: 5 } });
  for (const bad of [
    null, [], { limit: 5 }, { url: '/x', extra: 1 }, { url: '/very/long/path' }, { url: '/x', limit: 0 },
    { url: '/x', limit: 1.5 }, { url: '/x', limit: '5' }, { url: '/x', since: '2026-13-01' },
    { url: '/x', since: '2026-01-01; drop' }, { url: '/x', device_type: 'tv' },
  ]) {
    const r = validateInput(SCHEMA, bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(!String(r.message).includes('drop'), 'message never echoes the value');
  }
});
```
Run: `node --test tests/foundation/mcp-privacy-input.test.mjs` → FAIL (module not found).

- [ ] **Step 2: `types.ts`**

```ts
// Shared MCP types. Type-only module: import with `import type` (Node type stripping in foundation tests).

export type Permission = 'analytics:read' | 'ga4:read' | 'sql:execute';
export type DataClass = 'aggregate' | 'paths' | 'bot_traffic' | 'schema';
export type ErrorCode =
  | 'unauthorized' | 'auth_unavailable' | 'rate_limited' | 'rate_limit_unavailable' | 'denied_permission'
  | 'denied_site' | 'not_enabled' | 'invalid_input' | 'unknown_tool' | 'method_not_found' | 'tool_failed'
  | 'invalid_json' | 'invalid_request';

export interface PropSchema {
  type: 'string' | 'integer' | 'number' | 'boolean';
  description?: string;
  enum?: readonly string[];
  format?: 'date' | 'uuid';
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}
export interface ObjectSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
  required?: readonly string[];
  additionalProperties: false;
}

export interface ToolMeta {
  name: string;               // ^cortiq_[a-z0-9_]+$
  title: string;
  group: 'Sites & Schema' | 'Traffic Baseline' | 'Engagement & Behavior' | 'Forms & Funnels' | 'AI-Native';
  description: string;
  inputSchema: ObjectSchema;  // never contains site_id; the pipeline accepts and strips it
  permission: Permission;
  dataClasses: readonly DataClass[];
  costUnits: number;
  status: 'live' | 'beta';
  tables: readonly string[];  // the only tables ScopedDb lets the handler touch
}

export interface Principal {
  keyId: string;
  primarySiteId: string;
  siteIds: readonly string[];
  permissions: ReadonlySet<Permission>;
  rateLimit: number;
  expiresAt: string | null;
}

export interface DbResult { data: unknown; error: unknown; count?: number | null }
// deno-lint-ignore no-explicit-any
export type QueryBuilder = any;
export interface DbClient {
  from(table: string): QueryBuilder;
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<DbResult>;
}

export interface SiteRow { id: string; name: string | null; domain: string | null; created_at: string | null }
export interface ScopedDb {
  select(table: string, columns: string, options?: { count?: 'exact'; head?: boolean }): QueryBuilder;
  site(): Promise<SiteRow | null>;
  siteSessionIds(since: string, until: string, max?: number): Promise<readonly string[]>;
  bySessions(table: string, columns: string, ids: readonly string[],
             extra?: (q: QueryBuilder) => QueryBuilder): Promise<{ data: Record<string, unknown>[] | null; error: unknown }>;
}

// Extension points for later plans. Plan 1 leaves both empty; Plan 2 adds `ga4` to ToolServices, Plan 3 adds
// `analytics` to ToolServices and `sql_hash`/`normalized_sql` to AuditDetail. Only pipeline.ts builds them.
// deno-lint-ignore no-empty-interface
export interface ToolServices {}
// deno-lint-ignore no-empty-interface
export interface AuditDetail {}

/** Errors a handler may throw on purpose. Plan 1: invalid_input. Later plans add codes here, in ErrorCode,
 *  in AuditOutcome and in the mcp_tool_calls outcome CHECK, in one change. */
export type ToolErrorCode = 'invalid_input';

export interface ToolContext {
  db: ScopedDb;
  siteId: string;                                   // already authorized; the only site a handler may name
  now: Date;
  principal: Readonly<{ keyId: string; permissions: ReadonlySet<Permission> }>;
  services: ToolServices;                           // built by the pipeline; never a DbClient or service client
  annotate(detail: AuditDetail): void;              // merged into this call's audit row
}
export type ToolHandler = (ctx: ToolContext, input: Record<string, unknown>) => Promise<unknown>;
```

- [ ] **Step 3: `privacy.ts`**

```ts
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

export const ERRORS: Record<ErrorCode, { http: number; rpc: number; message: string }> = {
  unauthorized:           { http: 401, rpc: -32001, message: 'Invalid or missing API key' },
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
};
```
`rpc` -32003 is shared by `auth_unavailable`/`rate_limit_unavailable`, and -32602 by `invalid_input`/`unknown_tool` —
both pairs are fail-closed infra/caller-input errors that JSON-RPC has no dedicated code for. The JSON-RPC error
response's own `error.data.code` always carries the `ErrorCode` string (e.g. `"rate_limit_unavailable"`), so a caller
that needs to tell the two apart reads `data.code`, never the numeric `rpc` field alone.

If `node --test` cannot import `../aggregate.js` from a `.ts` file (it is ESM JS, so it should), keep the import and
check `tests/foundation/aggregate-helpers.test.mjs` for how it imports the same file.

- [ ] **Step 4: `input.ts`**

```ts
// Strict JSON-schema subset for tool arguments. Messages name the field, never echo the value.
import type { ObjectSchema, PropSchema } from './types.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function checkProp(name: string, p: PropSchema, v: unknown): string | null {
  switch (p.type) {
    case 'string':
      if (typeof v !== 'string') return `${name} must be a string`;
      if (p.maxLength !== undefined && v.length > p.maxLength) return `${name} is too long`;
      if (p.enum && !p.enum.includes(v)) return `${name} has an unsupported value`;
      if (p.format === 'date' && !validDate(v)) return `${name} must be YYYY-MM-DD`;
      if (p.format === 'uuid' && !UUID.test(v)) return `${name} must be a uuid`;
      return null;
    case 'integer':
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `${name} must be a number`;
      if (p.type === 'integer' && !Number.isInteger(v)) return `${name} must be an integer`;
      if (p.minimum !== undefined && v < p.minimum) return `${name} is too small`;
      if (p.maximum !== undefined && v > p.maximum) return `${name} is too large`;
      return null;
    case 'boolean':
      return typeof v === 'boolean' ? null : `${name} must be a boolean`;
    default:
      return `${name} has an unsupported type`;              // fail closed: a schema type nobody checks is refused
  }
}

export function validateInput(schema: ObjectSchema, input: unknown):
  { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  if (input === undefined) input = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'arguments must be an object' };
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(schema.properties, key)) return { ok: false, message: 'unknown argument' };
  }
  for (const req of schema.required ?? []) {
    if (value[req] === undefined) return { ok: false, message: `${req} is required` };
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (value[key] === undefined) continue;
    const err = checkProp(key, prop, value[key]);
    if (err) return { ok: false, message: err };
  }
  return { ok: true, value: { ...value } };
}
```
"unknown argument" does not name the key (it is attacker-chosen text).

- [ ] **Step 5: Pass and commit**

```bash
node --test tests/foundation/mcp-privacy-input.test.mjs
npm run test:foundation
git add supabase/functions/_shared/mcp/types.ts supabase/functions/_shared/mcp/privacy.ts supabase/functions/_shared/mcp/input.ts tests/foundation/mcp-privacy-input.test.mjs
git commit -m "feat(mcp): shared types, output privacy helpers and strict input validation"
```

---

## Task 8: Principal, rate limit and audit helpers (spec §5.1–5.4)

**Files:**
- Create: `supabase/functions/_shared/mcp/principal.ts`, `rate-limit.ts`, `audit.ts`
- Create: `tests/foundation/mcp-principal.test.mjs`

**Interfaces:**
- `sha256Hex(s: string): Promise<string>`
- `toPermissions(raw: unknown): Set<Permission>` — `read`/`analytics:read` → `analytics:read`, `ga4:read` →
  `ga4:read`; anything else (including `sql:execute` in plan 1) ignored.
- `authenticate(req: Request, client: DbClient, now?: Date): Promise<{ principal: Principal } | { error:
  'unauthorized' | 'auth_unavailable' }>`
- `authorize(principal: Principal, meta: ToolMeta, args: Record<string, unknown>): { siteId: string } | { error:
  'denied_permission' | 'denied_site' }`
- `consumeRateLimit(client: DbClient, keyId: string, cost: number, limit: number, timeoutMs?: number):
  Promise<'ok' | 'rate_limited' | 'rate_limit_unavailable'>`
- `recordToolCall(client: DbClient, row: AuditRow): Promise<void>` — never throws.

- [ ] **Step 1: Failing tests**

`tests/foundation/mcp-principal.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, toPermissions, authenticate, authorize } from '../../supabase/functions/_shared/mcp/principal.ts';
import { consumeRateLimit } from '../../supabase/functions/_shared/mcp/rate-limit.ts';
import { recordToolCall } from '../../supabase/functions/_shared/mcp/audit.ts';

const KEY = 'ctq_test_A1_READ_0000000000000001';
const row = { api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['read'], rate_limit: 50, expires_at: null };
const req = (auth) => new Request('https://x.test/', { method: 'POST', headers: auth ? { Authorization: auth } : {} });
const rpcClient = (impl) => ({ rpc: impl, from: () => { throw new Error('no from'); } });

test('sha256Hex matches Postgres encode(sha256(...),hex)', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('toPermissions maps legacy read and ignores unknown values', () => {
  assert.deepEqual([...toPermissions(['read', 'ga4:read', 'sql:execute', 'admin', 7])].sort(), ['analytics:read', 'ga4:read']);
  assert.deepEqual([...toPermissions(null)], []);
});

test('authenticate: valid key → principal', async () => {
  let args;
  const r = await authenticate(req(`Bearer ${KEY}`), rpcClient(async (fn, a) => { args = [fn, a]; return { data: [row], error: null }; }));
  assert.equal(args[0], 'validate_api_key');
  assert.equal(args[1].p_key_hash, await sha256Hex(KEY));
  assert.equal(r.principal.primarySiteId, 's1');
  assert.deepEqual(r.principal.siteIds, ['s1']);
  assert.ok(r.principal.permissions.has('analytics:read'));
  assert.equal(r.principal.rateLimit, 50);
});

test('authenticate: missing, short, long, unknown and expired keys → unauthorized', async () => {
  const none = rpcClient(async () => ({ data: [], error: null }));
  const never = rpcClient(async () => { throw new Error('must not be called'); });
  assert.deepEqual(await authenticate(req(null), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req('Basic abc'), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req('Bearer short'), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req(`Bearer ${'x'.repeat(201)}`), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), none), { error: 'unauthorized' });
  const expired = rpcClient(async () => ({ data: [{ ...row, expires_at: '2020-01-01T00:00:00Z' }], error: null }));
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), expired), { error: 'unauthorized' });
});

test('authenticate: RPC error or throw → auth_unavailable (fail closed)', async () => {
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), rpcClient(async () => ({ data: null, error: { message: 'x' } }))), { error: 'auth_unavailable' });
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), rpcClient(async () => { throw new Error('down'); })), { error: 'auth_unavailable' });
});

test('authorize: permission and site', () => {
  const p = { keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 10, expiresAt: null };
  const meta = { permission: 'analytics:read' };
  assert.deepEqual(authorize(p, meta, {}), { siteId: 's1' });
  assert.deepEqual(authorize(p, meta, { site_id: 's1' }), { siteId: 's1' });
  assert.deepEqual(authorize(p, meta, { site_id: 's2' }), { error: 'denied_site' });
  assert.deepEqual(authorize(p, meta, { site_id: ['s1'] }), { error: 'denied_site' });
  assert.deepEqual(authorize(p, { permission: 'ga4:read' }, {}), { error: 'denied_permission' });
});

test('consumeRateLimit: true/false/error/timeout/garbage', async () => {
  const c = (impl) => rpcClient(impl);
  assert.equal(await consumeRateLimit(c(async () => ({ data: true, error: null })), 'k', 1, 5), 'ok');
  assert.equal(await consumeRateLimit(c(async () => ({ data: false, error: null })), 'k', 1, 5), 'rate_limited');
  assert.equal(await consumeRateLimit(c(async () => ({ data: null, error: { message: 'x' } })), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(async () => ({ data: 'yes', error: null })), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(async () => { throw new Error('down'); }), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(() => new Promise(() => {})), 'k', 1, 5, 20), 'rate_limit_unavailable');
});

test('recordToolCall never throws', async () => {
  const inserted = [];
  const ok = { from: (t) => ({ insert: async (r) => { inserted.push([t, r]); return { error: null }; } }) };
  await recordToolCall(ok, { api_key_id: 'k', site_id: 's', tool: 'cortiq_top_pages', permission: 'analytics:read', outcome: 'ok', cost_units: 1, duration_ms: 3, rows_returned: 1, bytes_returned: 10 });
  assert.equal(inserted[0][0], 'mcp_tool_calls');
  const bad = { from: () => ({ insert: async () => { throw new Error('down'); } }) };
  await recordToolCall(bad, { api_key_id: 'k', site_id: 's', tool: 'cortiq_x', permission: null, outcome: 'error', cost_units: 1 });
});
```
Run → FAIL (module not found).

- [ ] **Step 2: `principal.ts`**

```ts
// Who is calling (spec §5.1–5.2). The site always comes from the key, never from input.
import type { DbClient, Permission, Principal, ToolMeta } from './types.ts';

const MIN_KEY = 20;
const MAX_KEY = 200;
const DEFAULT_RATE_LIMIT = 1000;

const PERMISSION_MAP: Record<string, Permission> = {
  'read': 'analytics:read',
  'analytics:read': 'analytics:read',
  'ga4:read': 'ga4:read',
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
```

- [ ] **Step 3: `rate-limit.ts`**

```ts
// Atomic, fail-closed rate limit (spec §5.3). Any answer other than a boolean is "unavailable", never "ok".
import type { DbClient } from './types.ts';

export async function consumeRateLimit(client: DbClient, keyId: string, cost: number, limit: number, timeoutMs = 1500):
  Promise<'ok' | 'rate_limited' | 'rate_limit_unavailable'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  try {
    const res = await Promise.race([
      Promise.resolve(client.rpc('consume_rate_limit', { p_api_key_id: keyId, p_cost: cost, p_limit: limit })),
      timeout,
    ]);
    if (res === 'timeout' || res.error) return 'rate_limit_unavailable';
    if (res.data === true) return 'ok';
    if (res.data === false) return 'rate_limited';
    return 'rate_limit_unavailable';
  } catch {
    return 'rate_limit_unavailable';
  } finally {
    clearTimeout(timer);
  }
}
```

- [ ] **Step 4: `audit.ts`**

```ts
// One row per tools/call (spec §5.4). No arguments or output are stored. A failed insert is logged, never thrown:
// the call already happened and the caller's answer must not depend on the audit store.
import type { AuditDetail, DbClient, Permission } from './types.ts';

export type AuditOutcome = 'ok' | 'denied_permission' | 'denied_site' | 'rate_limited' | 'rate_limit_unavailable'
  | 'invalid_input' | 'error';

export interface AuditRow extends AuditDetail {
  api_key_id: string;
  site_id: string;            // always the principal's own site
  tool: string;
  permission: Permission | null;
  outcome: AuditOutcome;
  cost_units: number;
  duration_ms?: number;
  rows_returned?: number;
  bytes_returned?: number;
}

export async function recordToolCall(client: DbClient, row: AuditRow): Promise<void> {
  try {
    const { error } = await client.from('mcp_tool_calls').insert(row);
    if (error) console.error('mcp audit insert failed');
  } catch {
    console.error('mcp audit insert failed');
  }
}
```

- [ ] **Step 5: Pass and commit**

```bash
node --test tests/foundation/mcp-principal.test.mjs
npm run test:foundation
git add supabase/functions/_shared/mcp/principal.ts supabase/functions/_shared/mcp/rate-limit.ts supabase/functions/_shared/mcp/audit.ts tests/foundation/mcp-principal.test.mjs
git commit -m "feat(mcp): principal with permissions/expiry, fail-closed rate limit, audit writer"
```

---

## Task 9: Catalog, scoped DB, the 22 handlers and the registry (spec §4, §5.2, §5.5)

**Files:**
- Create: `supabase/functions/_shared/mcp/catalog.ts`, `scoped-db.ts`, `registry.ts`
- Create: `supabase/functions/_shared/mcp/tools/common.ts`, `meta.ts`, `traffic.ts`, `engagement.ts`, `forms.ts`, `ai.ts`
- Create: `tests/foundation/mcp-scoped-db.test.mjs`, `tests/foundation/mcp-tool-isolation.test.mjs`,
  `tests/foundation/mcp-output-privacy.test.mjs`

**Interfaces:**
- `CATALOG: readonly ToolMeta[]` (22 entries, metadata only — no imports of handlers, so `gen-mcp-docs` can read it).
- `scopedDb(client: DbClient, siteId: string, tables: readonly string[]): ScopedDb` —
  `select` adds `.eq('site_id', siteId)` and refuses undeclared tables and the two tables without `site_id`
  (`sites`, `user_interactions`); `site()` reads the key's own site by id; `siteSessionIds` returns a frozen array
  registered in a private `WeakSet`; `bySessions` only accepts an array issued by `siteSessionIds` of the same
  `ScopedDb`.
- `HANDLERS: Record<string, ToolHandler>` (from `tools/*.ts`), `getTool(name): { meta: ToolMeta; handler: ToolHandler }
  | null`, `listTools(principal: Principal): ToolMeta[]` (tools whose permission the principal holds).

Handler rules (checked by the static test in Step 6):
1. A handler gets `(ctx, input)` and touches data only through `ctx.db` (and, from Plan 2 on, `ctx.services`). No
   `supabase`, `createClient`, `.from(`, `.rpc(` and no imports other than `../types.ts`, `../privacy.ts`,
   `../errors.ts`, `../../read-all.ts`, `./common.ts`, `../catalog.ts` (`cortiq_describe_schema` reads `CATALOG` to
   list tools; nothing else needs it).
2. The tables a handler names (`ctx.db.select('t'`, `ctx.db.bySessions('t'`, `siteSessionIds` → `tracking_sessions`,
   `ctx.db.site()` → `sites`) equal its catalog `tables` exactly.
3. Every URL in output goes through `urlPath`; every LIKE prefix through `likePrefix`; no session ids, element text,
   link labels or raw URLs in output. Output key names stay as today.
4. Errors are thrown as `new Error('<table> read failed')` — never `error.message` from the DB. A deliberate,
   caller-facing error is `throw new ToolError(code, message)` (`errors.ts`, Task 10) with a fixed message.

**Contract for Plans 2 and 3** (they build on exactly this; nothing else is added to a handler's reach):
- New data sources arrive as fields on `ToolServices`, created in `pipeline.ts` from `deps.services(siteId)`, bound
  to the authorized site. A handler never receives a `DbClient`, a service-role client or a credential.
- New caller-facing errors extend `ToolErrorCode` (plus `ErrorCode`, `AuditOutcome`, the outcome CHECK).
- New audit columns extend `AuditDetail` (plus a migration); handlers set them with `ctx.annotate`, never by
  writing `mcp_tool_calls` themselves.
- Tool names stay `^cortiq_[a-z0-9_]+$`; metadata goes in `CATALOG`, the handler in `tools/*.ts`.

- [ ] **Step 1: Failing scoped-db test**

`tests/foundation/mcp-scoped-db.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const ops = [];
const { client } = mockDatabase((op) => {
  ops.push(op);
  if (op.table === 'tracking_sessions') return { data: [{ session_id: 'x1' }, { session_id: 'x2' }], error: null };
  if (op.table === 'sites') return { data: [{ id: 's1', name: 'Site', domain: 'a.example.test', created_at: null }], error: null };
  return { data: [], error: null };
});

test('select is always site-scoped and limited to declared tables', async () => {
  ops.length = 0;
  const db = scopedDb(client, 's1', ['page_views']);
  await db.select('page_views', 'url').gte('viewed_at', '2026-01-01');
  assert.deepEqual(Object.fromEntries(ops[0].filters), { site_id: 's1' });
  assert.throws(() => db.select('ai_bot_traffic', 'url'), /not declared/);
  assert.throws(() => scopedDb(client, 's1', ['sites']).select('sites', 'id'), /not site-scoped/);
  assert.throws(() => scopedDb(client, 's1', ['user_interactions']).select('user_interactions', 'id'), /not site-scoped/);
});

test('site() reads only the own site by id', async () => {
  ops.length = 0;
  const site = await scopedDb(client, 's1', ['sites']).site();
  assert.equal(site.id, 's1');
  assert.deepEqual(Object.fromEntries(ops[0].filters), { id: 's1' });
  await assert.rejects(scopedDb(client, 's1', ['page_views']).site(), /not declared/);
});

test('bySessions accepts only ids issued by the same scoped db', async () => {
  ops.length = 0;
  const db = scopedDb(client, 's1', ['tracking_sessions', 'user_interactions', 'page_views']);
  const ids = await db.siteSessionIds('2026-01-01', '2026-02-01');
  assert.deepEqual([...ids], ['x1', 'x2']);
  assert.ok(Object.isFrozen(ids));
  assert.deepEqual(Object.fromEntries(ops[0].filters), { site_id: 's1' });
  await db.bySessions('user_interactions', 'element_tag', ids, (q) => q.eq('interaction_type', 'click'));
  const ui = ops.find((o) => o.table === 'user_interactions');
  assert.deepEqual(ui.conditions.find((c) => c.op === 'in'), { op: 'in', column: 'session_id', value: ['x1', 'x2'] });
  assert.ok(!ui.filters.some(([k]) => k === 'site_id'), 'user_interactions has no site_id column, so bySessions adds none');
  await db.bySessions('page_views', 'url', ids);
  const pv = ops.find((o) => o.table === 'page_views');
  assert.deepEqual(Object.fromEntries(pv.filters), { site_id: 's1' }, 'bySessions adds site_id for a site-scoped table even with no extra()');
  await assert.rejects(db.bySessions('user_interactions', 'x', ['forged']), /siteSessionIds/);
  const other = scopedDb(client, 's2', ['tracking_sessions', 'user_interactions', 'page_views']);
  await assert.rejects(other.bySessions('user_interactions', 'x', ids), /siteSessionIds/);
});
```
If `mockDatabase`'s operation does not expose `table`, use the property name it does expose (read
`tests/foundation/edge-harness.mjs`). Run → FAIL (module not found).

- [ ] **Step 2: `scoped-db.ts`**

```ts
// The only data access a tool handler gets (spec §5.2). Site comes from the key; handlers never see the client.
import { readAll, readAllIn } from '../read-all.ts';
import type { DbClient, QueryBuilder, ScopedDb, SiteRow } from './types.ts';

// Tables without a site_id column: reachable only through site() / bySessions().
const NOT_SITE_SCOPED = new Set(['sites', 'user_interactions']);

export function scopedDb(client: DbClient, siteId: string, tables: readonly string[]): ScopedDb {
  const declared = new Set(tables);
  const issued = new WeakSet<readonly string[]>();
  const need = (t: string) => { if (!declared.has(t)) throw new Error(`table ${t} not declared for this tool`); };

  return Object.freeze({
    select(table: string, columns: string, options?: { count?: 'exact'; head?: boolean }): QueryBuilder {
      need(table);
      if (NOT_SITE_SCOPED.has(table)) throw new Error(`table ${table} is not site-scoped`);
      return client.from(table).select(columns, options).eq('site_id', siteId);
    },

    async site(): Promise<SiteRow | null> {
      need('sites');
      const { data, error } = await client.from('sites')
        .select('id, name:site_name, domain, created_at').eq('id', siteId).limit(1);
      if (error) throw new Error('sites read failed');
      return (data?.[0] as SiteRow | undefined) ?? null;
    },

    async siteSessionIds(since: string, until: string, max = 5000): Promise<readonly string[]> {
      need('tracking_sessions');
      const { data, error } = await readAll(() => client.from('tracking_sessions').select('session_id')
        .eq('site_id', siteId).gte('started_at', since).lt('started_at', until), max);
      if (error) throw new Error('tracking_sessions read failed');
      const ids = Object.freeze((data ?? []).map((r) => r.session_id).filter((v): v is string => typeof v === 'string' && v !== ''));
      issued.add(ids);
      return ids;
    },

    async bySessions(table: string, columns: string, ids: readonly string[], extra?: (q: QueryBuilder) => QueryBuilder) {
      need(table);
      if (!issued.has(ids)) throw new Error('session ids must come from siteSessionIds of this scope');
      if (ids.length === 0) return { data: [], error: null };
      const res = await readAllIn([...ids], (chunk) => {
        let q = client.from(table).select(columns).in('session_id', chunk);
        // Site scoping: a table that carries site_id gets `.eq('site_id', siteId)` here, once, so a
        // caller's `extra` only has to add table-specific conditions (e.g. interaction_type) — it must
        // not repeat site_id itself. NOT_SITE_SCOPED tables (no site_id column) skip this.
        if (!NOT_SITE_SCOPED.has(table)) q = q.eq('site_id', siteId);
        return extra ? extra(q) : q;
      });
      if (res.error) throw new Error(`${table} read failed`);
      return res;
    },
  });
}
```
Run the scoped-db test → PASS.

- [ ] **Step 3: `catalog.ts`**

```ts
// Tool metadata — the single source for tools/list, permissions, cost, docs and the dashboard list.
// No handler imports here: scripts/gen-mcp-docs.mjs imports this file directly.
import type { ObjectSchema, PropSchema, ToolMeta } from './types.ts';

const DATE: PropSchema = { type: 'string', format: 'date', description: 'YYYY-MM-DD (UTC)' };
const WINDOW = { since: { ...DATE, description: 'YYYY-MM-DD, default 7 days ago' }, until: { ...DATE, description: 'YYYY-MM-DD, default today' } };
const LIMIT: PropSchema = { type: 'integer', minimum: 1, maximum: 500, description: 'Max rows (default 15)' };
const PATH: PropSchema = { type: 'string', maxLength: 512, description: 'URL or path prefix' };
const DEVICE: PropSchema = { type: 'string', enum: ['desktop', 'mobile', 'tablet'] };

function schema(properties: Record<string, PropSchema>, required: string[] = []): ObjectSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}
function tool(t: Omit<ToolMeta, 'permission' | 'costUnits' | 'status'> & Partial<Pick<ToolMeta, 'costUnits' | 'status'>>): ToolMeta {
  return Object.freeze({ permission: 'analytics:read', costUnits: 1, status: 'live', ...t });
}

export const CATALOG: readonly ToolMeta[] = Object.freeze([
  tool({ name: 'cortiq_list_sites', title: 'List sites', group: 'Sites & Schema', dataClasses: ['schema'], tables: ['sites'],
    description: 'The site this API key belongs to: id, name, domain, created_at.', inputSchema: schema({}) }),
  tool({ name: 'cortiq_describe_schema', title: 'Describe data', group: 'Sites & Schema', dataClasses: ['schema'], tables: ['ai_search_traffic'],
    description: 'What each tool measures, the dimensions it returns and which AI platforms were seen in the window. Call first.',
    inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_sessions_summary', title: 'Sessions summary', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions', 'page_views'], description: '…', inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_daily_visitors', title: 'Daily visitors', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'], description: '…', inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_bounce_rate', title: 'Bounce rate', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'], description: '…', inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_top_pages', title: 'Top pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT, url_prefix: PATH }) }),
  tool({ name: 'cortiq_top_sources', title: 'Top sources', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_entry_pages', title: 'Top entry pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['tracking_sessions', 'page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_exit_pages', title: 'Top exit pages', group: 'Traffic Baseline', dataClasses: ['aggregate', 'paths'], tables: ['page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_pageviews_by_device', title: 'Page views by device', group: 'Traffic Baseline', dataClasses: ['aggregate'], tables: ['tracking_sessions'], description: '…', inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_avg_engagement_time', title: 'Engagement time', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT, url_prefix: PATH }) }),
  tool({ name: 'cortiq_click_counts', title: 'Click counts', group: 'Engagement & Behavior', dataClasses: ['aggregate'], tables: ['tracking_sessions', 'user_interactions'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_heatmap_grid', title: 'Heatmap grid', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['heatmap_data'], description: '…', inputSchema: schema({ ...WINDOW, url: PATH, device_type: DEVICE }, ['url']) }),
  tool({ name: 'cortiq_top_rage_clicks', title: 'Rage clicks', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['behavioral_incidents'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_top_outbound', title: 'Outbound links', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['link_click_counts'],
    description: 'Most-clicked outbound link targets (host + path, identifying segments masked) from the daily link click counter. Link labels are not returned.',
    inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_web_vitals', title: 'Web vitals', group: 'Engagement & Behavior', dataClasses: ['aggregate', 'paths'], tables: ['page_views'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_form_analytics', title: 'Form analytics', group: 'Forms & Funnels', dataClasses: ['aggregate'], tables: ['form_sessions'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_funnel_completion', title: 'Funnel completion', group: 'Forms & Funnels', dataClasses: ['aggregate'], tables: ['funnel_analytics'], description: '…', inputSchema: schema(WINDOW) }),
  tool({ name: 'cortiq_ai_agent_traffic', title: 'AI agent traffic', group: 'AI-Native', dataClasses: ['aggregate', 'paths'], tables: ['ai_search_traffic'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_bot_analysis', title: 'AI bot analysis', group: 'AI-Native', dataClasses: ['bot_traffic', 'paths'], tables: ['ai_bot_traffic'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_agent_journey', title: 'AI agent journey', group: 'AI-Native', dataClasses: ['aggregate', 'paths'], tables: ['ai_agent_journey_steps', 'ai_agent_sessions'], description: '…', inputSchema: schema({ ...WINDOW, limit: LIMIT }) }),
  tool({ name: 'cortiq_ai_vs_human', title: 'AI vs human', group: 'AI-Native', dataClasses: ['aggregate'], tables: ['ai_search_traffic', 'tracking_sessions'], description: '…', inputSchema: schema(WINDOW) }),
]);
```
`'…'` in this listing means: **paste the exact `description` string of the same tool from the current `TOOLS` array
in `supabase/functions/mcp-server/index.ts`** (lines 67–330) — the catalog must not reword live tool descriptions
except the three given in full above. The `properties` above replace today's schemas: today's `limit: {type:'number'}`
becomes the bounded integer, and every schema gets `additionalProperties: false`. Before writing a tool's schema,
check its current `inputSchema.properties` in `TOOLS`; if a tool accepts a property not listed here (for example
`device_type` on another tool), add it with the matching shared definition. Check each handler's tables against its
`case` block (Task 9 Step 6 enforces the match).

- [ ] **Step 4: `tools/common.ts` and the handler files**

`tools/common.ts` — move `parseWindow`, `pct`, `defaultSince`, `defaultUntilExclusive` and `avg` verbatim from
`mcp-server/index.ts` (every small helper today's handlers share, not only the first two) and add:
```ts
import type { ToolContext } from '../types.ts';
export { parseWindow, pct, defaultSince, defaultUntilExclusive, avg };            // moved verbatim
export const limitOf = (input: Record<string, unknown>, fallback = 15): number =>
  typeof input.limit === 'number' ? input.limit : fallback;
export function windowOf(input: Record<string, unknown>) { return parseWindow(input as { since?: string; until?: string }); }
export type { ToolContext };
```

Each handler is the body of today's `case` block, moved into `export const cortiq_x: ToolHandler = async (ctx, input) => { … }`
with these mechanical rewrites:

| Today | Becomes |
|---|---|
| `supabase.from(T).select(C).eq('site_id', siteId)` | `ctx.db.select(T, C)` |
| `supabase.from(T).select(C, { count: 'exact', head: true }).eq('site_id', siteId)` | `ctx.db.select(T, C, { count: 'exact', head: true })` |
| `readAll(() => supabase.from('tracking_sessions').select('session_id').eq('site_id', siteId).gte('started_at', since).lt('started_at', until), 5000)` + `.map(s => s.session_id)` | `await ctx.db.siteSessionIds(since, until, 5000)` |
| `readAllIn(sids, (chunk) => supabase.from(T).select(C).in('session_id', chunk).eq('site_id', siteId).eq(…))` | `ctx.db.bySessions(T, C, sids, (q) => q.eq(…))` — `bySessions` adds the `site_id` filter itself for a site-scoped table, so the `(q) => q.eq(…)` callback only needs any *other* condition (e.g. `interaction_type`); never pass `site_id` into it |
| `const { since, until } = parseWindow(input); const limit = input.limit ?? 15;` | `const { since, until } = windowOf(input); const limit = limitOf(input);` |
| `.like('url', \`${input.url_prefix}%\`)` | `.like('url', likePrefix(String(input.url_prefix)))` |
| grouping or returning `r.url` / `conversion_page` / `pages_viewed[]` | `urlPath(r.url)` (group **after** mapping, so `/a?x=1` and `/a?x=2` merge) |
| `if (error) throw new Error(error.message)` | `if (error) throw new Error('<table> read failed')` |
| `siteId` in output | `ctx.siteId` |

Example — `tools/traffic.ts` `cortiq_top_pages` after the rewrite (shape of today's block kept; URL grouping now on the
masked path):
```ts
import { readAll } from '../../read-all.ts';
import { likePrefix, urlPath } from '../privacy.ts';
import type { ToolHandler } from '../types.ts';
import { limitOf, windowOf } from './common.ts';

export const cortiq_top_pages: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => {
    const q = ctx.db.select('page_views', 'url, time_on_page').gte('viewed_at', since).lt('viewed_at', until);
    return input.url_prefix ? q.like('url', likePrefix(String(input.url_prefix))) : q;
  });
  if (error) throw new Error('page_views read failed');
  const byPath = new Map<string, number>();
  for (const r of data ?? []) {
    const p = urlPath(r.url);
    byPath.set(p, (byPath.get(p) ?? 0) + 1);
  }
  // …rest of today's block unchanged, reading from byPath instead of the raw-URL map…
};
```
(Keep today's selected columns and output keys; the snippet shows only the rewritten parts.)

Tools whose behaviour changes (full code):

`tools/meta.ts`:
```ts
import type { ToolHandler } from '../types.ts';
import { windowOf } from './common.ts';
import { CATALOG } from '../catalog.ts';

export const cortiq_list_sites: ToolHandler = async (ctx) => {
  const site = await ctx.db.site();                      // fixes today's select of the non-existent sites.name
  return { sites: site ? [site] : [] };
};

export const cortiq_describe_schema: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const { data } = await ctx.db.select('ai_search_traffic', 'ai_platform').gte('created_at', since).lt('created_at', until).limit(200);
  const aiPlatforms = [...new Set((data ?? []).map((r: Record<string, string>) => r.ai_platform).filter(Boolean))];
  return {
    site_id: ctx.siteId,
    tools: CATALOG.map((t) => ({ name: t.name, group: t.group, measures: t.description, data_classes: t.dataClasses })),
    privacy: 'Pages are returned as paths without query strings or fragments; identifying path segments are shown as :id. No session ids, element text or link labels are returned.',
    ai_platforms_tracked_this_period: aiPlatforms,
    device_types: ['mobile', 'tablet', 'desktop'],
    note: 'Every tool is scoped to the site of your API key.',
    window: { since, until },
  };
};
```
(Today's `available_tables` text named `session_id`, `element_text` and raw columns; it is replaced by the catalog.)

`tools/engagement.ts` `cortiq_top_outbound` (from `link_click_counts`, which has no session ids):
```ts
export const cortiq_top_outbound: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('link_click_counts', 'link_key, click_count')
    .eq('link_kind', 'link').gte('day', since.slice(0, 10)).lt('day', until.slice(0, 10)));
  if (error) throw new Error('link_click_counts read failed');
  const byTarget = new Map<string, number>();
  for (const r of data ?? []) {
    const target = linkTarget(r.link_key);
    if (!target) continue;
    byTarget.set(target, (byTarget.get(target) ?? 0) + Number(r.click_count ?? 0));
  }
  return {
    outbound: [...byTarget.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
      .map(([target, clicks]) => ({ target, clicks })),
    note: 'Daily link click counter; host + path with identifying segments masked. Labels and visitors are not returned.',
    window: { since, until },
  };
};
```
`readAll` orders by `id`; `link_click_counts.id` exists (uuid), so pagination works. `since`/`until` from
`parseWindow` are ISO timestamps; `slice(0, 10)` gives the date for the `day` column — check `parseWindow`'s output
format when moving it and adjust if it returns a different shape.

`cortiq_heatmap_grid`: validation makes `url` required (no more `{ error: 'url parameter is required' }`); query uses
`.like('url', likePrefix(String(input.url)))`; output `url: urlPath(input.url)`.
`cortiq_top_rage_clicks`: map rows to `{ ...r, url: urlPath(r.url) }`; on error throw `'behavioral_incidents read failed'`.
`cortiq_form_analytics`: delete the `form_analytics select('*')` fallback; only `form_sessions`.
`cortiq_ai_agent_journey`: map every URL field (`url`, `conversion_page`, each of `pages_viewed`) through `urlPath`.
`cortiq_click_counts`: `const sids = await ctx.db.siteSessionIds(since, until, 5000)` then
`ctx.db.bySessions('user_interactions', 'element_tag, element_class', sids, (q) => q.eq('interaction_type', 'click'))`.
`cortiq_top_entry_pages`: today's handler calls `siteSessionIds` once and then passes `sessionIds.slice(0, 500)` into
the `page_views` read. `bySessions` only accepts an array it issued itself (the WeakSet check), so a `.slice(...)` —
which allocates a new array — throws `session ids must come from siteSessionIds of this scope`. Call
`await ctx.db.siteSessionIds(since, until, 500)` directly with the 500 cap already in place, and pass that result
straight into `ctx.db.bySessions('page_views', 'url, session_id', sids)` — no re-slicing afterwards. `page_views` is
site-scoped, so `bySessions` itself adds the `.eq('site_id', ctx.siteId)` that today's handler chains alongside
`.in('session_id', chunk)`; the call needs no `extra` for it.
`cortiq_execute_query`: not moved (removed).

- [ ] **Step 5: `registry.ts`**

```ts
import { CATALOG } from './catalog.ts';
import type { Principal, ToolHandler, ToolMeta } from './types.ts';
import * as meta from './tools/meta.ts';
import * as traffic from './tools/traffic.ts';
import * as engagement from './tools/engagement.ts';
import * as forms from './tools/forms.ts';
import * as ai from './tools/ai.ts';

export const HANDLERS: Readonly<Record<string, ToolHandler>> = Object.freeze({ ...meta, ...traffic, ...engagement, ...forms, ...ai });

const BY_NAME = new Map(CATALOG.map((m) => [m.name, m]));

export function getTool(name: unknown): { meta: ToolMeta; handler: ToolHandler } | null {
  if (typeof name !== 'string' || !BY_NAME.has(name) || !Object.hasOwn(HANDLERS, name)) return null;
  return { meta: BY_NAME.get(name)!, handler: HANDLERS[name] };
}

export function listTools(principal: Principal): ToolMeta[] {
  // 'beta' tools are listed too (their description says beta); a permission is what hides a tool.
  return CATALOG.filter((m) => principal.permissions.has(m.permission));
}
```
Only `cortiq_*` handler exports are allowed in `tools/*.ts` (helpers live in `common.ts`, which the registry does not
spread).

- [ ] **Step 6: Static isolation test**

`tests/foundation/mcp-tool-isolation.test.mjs`:
```js
// Handlers reach data only through ScopedDb, and only the tables their catalog entry declares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';

const DIR = new URL('../../supabase/functions/_shared/mcp/tools/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.ts'));
const src = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(f, DIR), 'utf8')]));
const ALLOWED_IMPORTS = new Set(['../types.ts', '../privacy.ts', '../errors.ts', '../../read-all.ts', './common.ts', '../catalog.ts']);

test('catalog and handlers match one to one', () => {
  assert.deepEqual(Object.keys(HANDLERS).sort(), CATALOG.map((m) => m.name).sort());
  assert.equal(CATALOG.length, 22);
  assert.ok(!CATALOG.some((m) => m.name === 'cortiq_execute_query'));
  for (const m of CATALOG) {
    assert.match(m.name, /^cortiq_[a-z0-9_]+$/);
    assert.equal(m.inputSchema.additionalProperties, false, m.name);
    assert.ok(!('site_id' in m.inputSchema.properties), m.name);
  }
});

test('tool files never touch the client directly and import only allowed modules', () => {
  for (const [f, s] of Object.entries(src)) {
    for (const bad of [/createClient/, /\bsupabase\b/, /\.rpc\(/, /\.from\(/, /Deno\.env/, /fetch\(/]) {
      assert.ok(!bad.test(s), `${f} matches ${bad}`);
    }
    for (const [, spec] of s.matchAll(/from\s+'([^']+)'/g)) assert.ok(ALLOWED_IMPORTS.has(spec), `${f} imports ${spec}`);
  }
});

test('each handler uses exactly the tables its catalog entry declares', () => {
  const all = Object.values(src).join('\n');
  const chunks = all.split(/(?=export const cortiq_)/).filter((c) => c.startsWith('export const cortiq_'));
  assert.equal(chunks.length, 22);
  for (const chunk of chunks) {
    const name = chunk.match(/^export const (cortiq_\w+)/)[1];
    const used = new Set([
      ...[...chunk.matchAll(/ctx\.db\.(?:select|bySessions)\('(\w+)'/g)].map((m) => m[1]),
      ...(/ctx\.db\.siteSessionIds\(/.test(chunk) ? ['tracking_sessions'] : []),
      ...(/ctx\.db\.site\(\)/.test(chunk) ? ['sites'] : []),
    ]);
    const declared = CATALOG.find((m) => m.name === name).tables;
    assert.deepEqual([...used].sort(), [...declared].sort(), name);
  }
});
```
`all.split(/(?=export const cortiq_)/)` attributes every line up to the *next* `export const cortiq_` to the
current handler, including a trailing helper or comment physically placed after the handler's closing brace but
before the next export. That is accepted here: `tools/*.ts` files hold nothing but `cortiq_*` exports and `import`
lines (Rule 1 already forbids anything else at module scope), so there is no trailing code for a chunk to wrongly
absorb; the risk is theoretical for this file layout, not fixed with extra parsing.

- [ ] **Step 7: Output-privacy test with poison rows**

`tests/foundation/mcp-output-privacy.test.mjs`:
```js
// Every handler, fed rows full of poison, returns none of it (spec §5.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { HANDLERS } from '../../supabase/functions/_shared/mcp/registry.ts';
import { scopedDb } from '../../supabase/functions/_shared/mcp/scoped-db.ts';

const POISON = ['sess-SECRET', 'TEXT-SECRET', 'email=', 'FRAG-SECRET', 'x%40y.z', 'ORDER-123456'];
const URL_ = 'https://a.example.test/orders/ORDER-123456?email=x%40y.z#FRAG-SECRET';
const row = {
  id: 'r1', session_id: 'sess-SECRET', url: URL_, referrer: 'https://ref.example.test/p?email=x%40y.z#FRAG-SECRET',
  element_text: 'TEXT-SECRET', element_tag: 'a', element_class: 'btn', element_id: 'cta',
  link_key: 'partner.example.test/offer/ORDER-123456?email=x%40y.z', link_label: 'TEXT-SECRET', link_kind: 'link', click_count: 3,
  ai_platform: 'chatgpt', bot_type: 'GPTBot', bot_name: 'GPTBot', request_type: 'training', grid_x: 10, grid_y: 20,
  conversion_page: URL_, pages_viewed: [URL_], time_on_page: 5, duration_seconds: 30, page_views: 2, device_type: 'desktop',
  form_id: 'f1', form_type: 'contact', step_index: 0, step_name: 'Start', sessions_entered: 1, sessions_completed: 1,
  incident_count: 2, visitor_count: 1, step_number: 1, lcp: 1200, cls: 0.01, started_at: '2026-01-02T00:00:00Z',
  viewed_at: '2026-01-02T00:00:00Z', created_at: '2026-01-02T00:00:00Z', day: '2026-01-02', site_name: 'Site',
};
const { client } = mockDatabase((op) => (op.range && op.range[0] > 0 ? { data: [], error: null, count: 0 } : { data: [row], error: null, count: 1 }));

for (const meta of CATALOG) {
  test(`${meta.name} output carries no poison`, async () => {
    const input = meta.inputSchema.required?.includes('url') ? { url: '/orders' } : {};
    const out = JSON.stringify(await HANDLERS[meta.name]({ db: scopedDb(client, 's1', meta.tables), siteId: 's1', now: new Date() }, input));
    for (const p of POISON) assert.ok(!out.includes(p), `${meta.name} leaks ${p}: ${out.slice(0, 300)}`);
  });
}
```

- [ ] **Step 8: Run and commit**

```bash
node --test tests/foundation/mcp-scoped-db.test.mjs tests/foundation/mcp-tool-isolation.test.mjs tests/foundation/mcp-output-privacy.test.mjs
npm run test:foundation
```
Expected: PASS. A failure in the output-privacy test names the tool and the marker; fix the handler (map through
`urlPath`/`linkTarget` or drop the field), never the test.
```bash
git add supabase/functions/_shared/mcp/catalog.ts supabase/functions/_shared/mcp/scoped-db.ts supabase/functions/_shared/mcp/registry.ts supabase/functions/_shared/mcp/tools/common.ts supabase/functions/_shared/mcp/tools/meta.ts supabase/functions/_shared/mcp/tools/traffic.ts supabase/functions/_shared/mcp/tools/engagement.ts supabase/functions/_shared/mcp/tools/forms.ts supabase/functions/_shared/mcp/tools/ai.ts tests/foundation/mcp-scoped-db.test.mjs tests/foundation/mcp-tool-isolation.test.mjs tests/foundation/mcp-output-privacy.test.mjs
git commit -m "feat(mcp): tool catalog, site-scoped db, 22 handlers moved behind it with output privacy"
```

---

## Task 10: Pipeline and thin mcp-server transport (spec §5.1, §5.3, §5.6, §8)

**Files:**
- Create: `supabase/functions/_shared/mcp/pipeline.ts`, `supabase/functions/_shared/mcp/errors.ts`
- Rewrite: `supabase/functions/mcp-server/index.ts` (transport only; all `TOOLS`, `executeTool`, `parseWindow`, `pct`
  and the `execute_query` case are removed — they now live in `_shared/mcp/`)
- Create: `tests/foundation/mcp-pipeline.test.mjs`, `tests/foundation/mcp-server-edge.test.mjs`
- Modify: `tests/mcp-e2e/isolation.test.mjs`, `tests/mcp-e2e/auth.test.mjs` (remove the Task 10 `todo` markers)

**Interfaces:**
- `callTool(deps: { client: DbClient; principal: Principal; now?: Date; timeoutMs?: number;
  services?: (siteId: string) => ToolServices; lookup?: typeof getTool }, name: unknown,
  args: unknown): Promise<{ ok: true; result: unknown } | { ok: false; code: ErrorCode; message: string }>`
  (`services` defaults to `() => ({})`; `lookup` defaults to `getTool` and exists for tests only).
- `class ToolError extends Error { constructor(code: ToolErrorCode, message: string) }` in `errors.ts`: the pipeline
  returns `{ ok: false, code, message }` and audits outcome `code`. Any other throw → `tool_failed`, outcome `error`.
- Order, fixed: **getTool → authorize → consumeRateLimit(cost) → validateInput → handler → audit**. Every exit after
  `getTool` writes exactly one audit row. The audit `site_id` is the `siteId` `authorize()` returns on success; when
  `authorize()` denies the call (no `siteId` in its result), the audit row falls back to `principal.primarySiteId` —
  never the caller's (denied) `site_id` argument.

- [ ] **Step 1: Failing pipeline test**

`tests/foundation/mcp-pipeline.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { callTool } from '../../supabase/functions/_shared/mcp/pipeline.ts';

function setup({ rate = true, rateError = null, rows = [{ id: 'r', url: '/a', viewed_at: '2026-01-02' }] } = {}) {
  const calls = [];
  const { client } = mockDatabase((op) => {
    calls.push(op);
    if (op.rpc === 'consume_rate_limit') return rateError ? { data: null, error: rateError } : { data: rate, error: null };
    if (op.table === 'mcp_tool_calls') return { data: null, error: null };
    return { data: op.range && op.range[0] > 0 ? [] : rows, error: null, count: rows.length };
  });
  const principal = Object.freeze({ keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 1000, expiresAt: null });
  return { calls, client, principal };
}
const audits = (calls) => calls.filter((c) => c.table === 'mcp_tool_calls').map((c) => c.payload);
const order = (calls) => calls.map((c) => c.rpc ?? c.table);

test('happy path: rate limit before data, one ok audit row on the own site', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { limit: 5 });
  assert.equal(r.ok, true);
  const seq = order(s.calls);
  assert.ok(seq.indexOf('consume_rate_limit') < seq.indexOf('page_views'));
  const [a] = audits(s.calls);
  assert.equal(a.outcome, 'ok'); assert.equal(a.site_id, 's1'); assert.equal(a.api_key_id, 'k1');
  assert.equal(audits(s.calls).length, 1);
});

test('unknown tool: generic error, no rate charge', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_execute_query', { sql: 'select 1' });
  assert.deepEqual([r.ok, r.code], [false, 'unknown_tool']);
  assert.ok(!order(s.calls).includes('consume_rate_limit'));
});

test('site_id of another site is denied before rate limit and data', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { site_id: 's2' });
  assert.deepEqual([r.ok, r.code], [false, 'denied_site']);
  assert.deepEqual(order(s.calls), ['mcp_tool_calls']);
  assert.equal(audits(s.calls)[0].site_id, 's1');
  assert.ok(!JSON.stringify(r).includes('s2'));
});

test('missing permission is denied', async () => {
  const s = setup();
  const p = { ...s.principal, permissions: new Set() };
  const r = await callTool({ ...s, principal: p }, 'cortiq_top_pages', {});
  assert.equal(r.code, 'denied_permission');
});

test('rate limited and rate limit unavailable both stop before data', async () => {
  for (const [opts, code] of [[{ rate: false }, 'rate_limited'], [{ rateError: { message: 'boom' } }, 'rate_limit_unavailable']]) {
    const s = setup(opts);
    const r = await callTool(s, 'cortiq_top_pages', {});
    assert.equal(r.code, code);
    assert.ok(!order(s.calls).includes('page_views'));
    assert.equal(audits(s.calls)[0].outcome, code);
  }
});

test('invalid input is charged and audited, message has no value', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { limit: 'DROP TABLE' });
  assert.equal(r.code, 'invalid_input');
  assert.ok(!r.message.includes('DROP'));
  assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
});

test('handler error returns a generic message and audits error', async () => {
  const s = setup();
  const calls = [];
  const { client } = mockDatabase((op) => {
    calls.push(op);
    if (op.rpc) return { data: true, error: null };
    if (op.table === 'mcp_tool_calls') return { data: null, error: null };
    return { data: null, error: { message: 'relation "secret_internal" does not exist' } };
  });
  const r = await callTool({ ...s, client }, 'cortiq_top_pages', {});
  assert.equal(r.code, 'tool_failed');
  assert.ok(!r.message.includes('secret_internal'));
  assert.equal(audits(calls)[0].outcome, 'error');
});
```
If `mockDatabase` exposes RPC calls under another property than `op.rpc`, or insert payloads under another name than
`op.payload`, adjust the helpers to the harness names (Task 3 documents them). Run → FAIL.

- [ ] **Step 2: `pipeline.ts`**

```ts
// One path for every tools/call (spec §5.1): tool → authorize → rate limit → input → handler → audit.
import { authorize } from './principal.ts';
import { consumeRateLimit } from './rate-limit.ts';
import { recordToolCall, type AuditOutcome } from './audit.ts';
import { validateInput } from './input.ts';
import { getTool } from './registry.ts';
import { scopedDb } from './scoped-db.ts';
import { ERRORS } from './privacy.ts';
import { ToolError } from './errors.ts';
import type { AuditDetail, DbClient, ErrorCode, Principal, ToolServices } from './types.ts';

type Deps = { client: DbClient; principal: Principal; now?: Date; timeoutMs?: number;
              services?: (siteId: string) => ToolServices; lookup?: typeof getTool };
type Result = { ok: true; result: unknown } | { ok: false; code: ErrorCode; message: string };

const fail = (code: ErrorCode): Result => ({ ok: false, code, message: ERRORS[code].message });

export async function callTool(deps: Deps, name: unknown, rawArgs: unknown): Promise<Result> {
  const started = Date.now();
  const tool = (deps.lookup ?? getTool)(name);
  if (!tool) return fail('unknown_tool');
  const { meta, handler } = tool;
  const { client, principal } = deps;
  let detail: AuditDetail = {};

  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...(rawArgs as Record<string, unknown>) } : {};

  const authResult = authorize(principal, meta, args);
  // On success this is the authorized site; on denial there is no authorized site yet, so the audit row still needs
  // a site_id — the key's own primary site, never the caller's (denied) argument.
  const siteId = 'siteId' in authResult ? authResult.siteId : principal.primarySiteId;
  const audit = (outcome: AuditOutcome, extra: { rows?: number | null; bytes?: number } = {}) =>
    recordToolCall(client, { ...detail, api_key_id: principal.keyId, site_id: siteId, tool: meta.name,
      permission: meta.permission, outcome, cost_units: meta.costUnits, duration_ms: Date.now() - started,
      rows_returned: extra.rows ?? undefined, bytes_returned: extra.bytes });

  if ('error' in authResult) { await audit(authResult.error); return fail(authResult.error); }

  const rate = await consumeRateLimit(client, principal.keyId, meta.costUnits, principal.rateLimit, deps.timeoutMs);
  if (rate !== 'ok') { await audit(rate); return fail(rate); }

  delete args.site_id;                                       // checked above; never reaches a handler
  const checked = validateInput(meta.inputSchema, args);
  if (!checked.ok) { await audit('invalid_input'); return { ok: false, code: 'invalid_input', message: checked.message }; }

  try {
    const ctx = {
      db: scopedDb(client, siteId, meta.tables), siteId, now: deps.now ?? new Date(),
      principal: Object.freeze({ keyId: principal.keyId, permissions: principal.permissions }),
      services: (deps.services ?? (() => ({})))(siteId),
      annotate: (d: AuditDetail) => { detail = { ...detail, ...d }; },
    };
    const result = await handler(ctx, checked.value);
    const text = JSON.stringify(result);
    await audit('ok', { rows: countRows(result), bytes: text.length });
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
```

`errors.ts`:
```ts
// A deliberate, caller-facing tool error. `message` is a fixed string written by the handler — never DB or API text.
import type { ToolErrorCode } from './types.ts';

export class ToolError extends Error {
  constructor(readonly code: ToolErrorCode, message: string) { super(message); this.name = 'ToolError'; }
}
```

Add to `tests/foundation/mcp-pipeline.test.mjs` (the extension contract Plans 2 and 3 rely on):
```js
import { ToolError } from '../../supabase/functions/_shared/mcp/errors.ts';

const fakeTool = (handler) => () => ({ meta: { name: 'cortiq_fake', permission: 'analytics:read', costUnits: 1,
  tables: [], inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, handler });

test('ToolError keeps its code and fixed message and is audited with that outcome', async () => {
  const s = setup();
  const r = await callTool({ ...s, lookup: fakeTool(async () => { throw new ToolError('invalid_input', 'Bad range.'); }) }, 'cortiq_fake', {});
  assert.deepEqual(r, { ok: false, code: 'invalid_input', message: 'Bad range.' });
  assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
});

test('ctx carries services for the authorized site, a frozen principal view and annotate', async () => {
  const s = setup();
  let seen;
  const services = (siteId) => ({ probe: siteId });
  const r = await callTool({ ...s, services, lookup: fakeTool(async (ctx) => {
    seen = ctx;
    ctx.annotate({ sql_hash: 'h1' });
    return { rows: [] };
  }) }, 'cortiq_fake', {});
  assert.equal(r.ok, true);
  assert.equal(seen.services.probe, 's1');
  assert.ok(Object.isFrozen(seen.principal));
  assert.ok(!('siteIds' in seen.principal) && !('client' in seen) && !('svc' in seen));
  assert.equal(audits(s.calls)[0].sql_hash, 'h1');
});
```
`authorize(principal, meta, args)` (Task 8) returns `{ siteId: string } | { error: 'denied_permission' | 'denied_site' }`;
`consumeRateLimit(client, keyId, cost, limit, timeoutMs?)` (Task 8) returns
`'ok' | 'rate_limited' | 'rate_limit_unavailable'` — called with `principal.keyId` and `principal.rateLimit`, not the
`principal` object itself; `validateInput` (Task 7) returns `{ ok: true; value } | { ok: false; message }`.
`ERRORS[code].message` is the generic text from Task 7. Run the pipeline test → PASS.

- [ ] **Step 3: Failing edge test for the transport**

`tests/foundation/mcp-server-edge.test.mjs` (style of the existing `loadEdge` tests, e.g.
`tests/foundation/gpc-sharing-stop.test.mjs`):
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const KEY = 'ctq_' + 'a'.repeat(40);
function db({ valid = true, rate = true } = {}) {
  const ops = [];
  const { client } = mockDatabase((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return valid
      ? { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read'], rate_limit: 1000, expires_at: null }], error: null }
      : { data: [], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    return { data: [], error: null, count: 0 };
  });
  return { ops, client };
}
const rpc = (method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
const req = (body, key = KEY) => new Request('https://x.test/functions/v1/mcp-server', {
  method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body });

async function serve(d, env = { MCP_SITE_ALLOWLIST: 's1' }) {
  return loadEdge('mcp-server', d.client, { env });
}

test('no key → 401, nothing else touched', async () => {
  const d = db(); const h = await serve(d);
  const res = await h(new Request('https://x.test/', { method: 'POST', body: rpc('tools/list') }));
  assert.equal(res.status, 401);
  assert.equal(d.ops.length, 0);
});

test('invalid key → 401 with the generic message', async () => {
  const d = db({ valid: false }); const h = await serve(d);
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, -32001);
});

test('site not in MCP_SITE_ALLOWLIST → 403 not_enabled', async () => {
  const d = db(); const h = await serve(d, { MCP_SITE_ALLOWLIST: 'other' });
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, -32006);
});

test('tools/list lists 22 tools without execute_query and charges 1 unit', async () => {
  const d = db(); const h = await serve(d);
  const body = await (await h(req(rpc('tools/list')))).json();
  assert.equal(body.result.tools.length, 22);
  assert.ok(!body.result.tools.some((t) => t.name === 'cortiq_execute_query'));
  assert.ok(d.ops.some((o) => o.rpc === 'consume_rate_limit'));
});

test('bad JSON → -32700; unknown method → -32601', async () => {
  const d = db(); const h = await serve(d);
  assert.equal((await (await h(req('{'))).json()).error.code, -32700);
  assert.equal((await (await h(req(rpc('resources/list')))).json()).error.code, -32601);
});

test('rate limited → 429', async () => {
  const d = db({ rate: false }); const h = await serve(d);
  assert.equal((await h(req(rpc('tools/list')))).status, 429);
});

test('tools/call with another site_id → -32005 and no data read', async () => {
  const d = db(); const h = await serve(d);
  const body = await (await h(req(rpc('tools/call', { name: 'cortiq_top_pages', arguments: { site_id: 's2' } })))).json();
  assert.equal(body.error.code, -32005);
  assert.ok(!d.ops.some((o) => o.table === 'page_views'));
});
```
If `loadEdge` takes other option names (env, client injection), use the ones it documents. Run → FAIL.

- [ ] **Step 4: Rewrite `mcp-server/index.ts`**

```ts
// MCP transport (JSON-RPC over HTTP). Auth, scope, rate limit and audit live in _shared/mcp/.
import { createClient } from '../_shared/supabase.ts';
import { authenticate } from '../_shared/mcp/principal.ts';
import { consumeRateLimit } from '../_shared/mcp/rate-limit.ts';
import { callTool } from '../_shared/mcp/pipeline.ts';
import { listTools } from '../_shared/mcp/registry.ts';
import { ERRORS } from '../_shared/mcp/privacy.ts';
import type { ErrorCode } from '../_shared/mcp/types.ts';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, mcp-session-id', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const PROTOCOL = '2024-11-05';                                           // today's value — a copy-paste must not change it
const SERVER_VERSION = '1.0.0';                                          // today's value

function reply(id: unknown, result: unknown, status = 200) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
function error(id: unknown, code: ErrorCode, message?: string) {
  const e = ERRORS[code];
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code: e.rpc, message: message ?? e.message } }),
    { status: e.http, headers: { ...CORS, 'content-type': 'application/json' } });
}
function allowlisted(siteId: string): boolean {
  const raw = Deno.env.get('MCP_SITE_ALLOWLIST');
  if (raw === undefined) return false;                     // fail closed: unset = nobody (spec §11 item 2)
  if (raw.trim() === '*') return true;
  return raw.split(',').map((s) => s.trim()).includes(siteId);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return error(null, 'invalid_request');
  const client = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
  const started = Date.now();
  try {
    const auth = await authenticate(req, client);
    if ('error' in auth) return error(null, auth.error);
    const principal = auth.principal;
    if (!allowlisted(principal.primarySiteId)) return error(null, 'not_enabled');

    let msg: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
    try { msg = await req.json(); } catch { return error(null, 'invalid_json'); }
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return error(null, 'invalid_request');
    const id = msg.id;

    let res: Response;
    if (msg.method === 'tools/call') {
      const out = await callTool({ client, principal }, msg.params?.name, msg.params?.arguments);
      res = out.ok
        ? reply(id, { content: [{ type: 'text', text: JSON.stringify(out.result) }] })
        : error(id, out.code, out.message);
    } else if (['initialize', 'ping', 'tools/list', 'notifications/initialized'].includes(msg.method)) {
      const rate = await consumeRateLimit(client, principal.keyId, 1, principal.rateLimit);
      if (rate !== 'ok') return error(id, rate);
      if (msg.method === 'initialize') res = reply(id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'cortiq-analytics', version: SERVER_VERSION } });
      else if (msg.method === 'tools/list') res = reply(id, { tools: listTools(principal).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema })) });
      else if (msg.method === 'notifications/initialized') res = new Response(null, { status: 202, headers: CORS });
      else res = reply(id, {});
    } else {
      res = error(id, 'method_not_found');
    }

    // Existing per-request usage log (shared with sentrisk-api); never blocks the reply.
    const usage = client.rpc('log_api_usage', { p_api_key_id: principal.keyId, p_endpoint: `/mcp-server/${msg.method}`, p_method: 'POST',
      p_status_code: res.status, p_response_time_ms: Date.now() - started,
      p_request_ip: req.headers.get('x-forwarded-for') ?? '', p_user_agent: req.headers.get('user-agent') ?? '' });
    (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(Promise.resolve(usage).catch(() => {}));
    return res;
  } catch (err) {
    console.error('mcp-server failed', err instanceof Error ? err.message : 'unknown');
    return error(null, 'tool_failed');
  }
});
```
`PROTOCOL`, `SERVER_VERSION`, `serverInfo.name` and the CORS headers above already match today's `index.ts` — if a
later change to that file differs, copy its current values instead of the ones here. `log_api_usage`'s parameters
above are today's real argument names and values (`p_endpoint: '/mcp-server/<method>'`, `p_method: 'POST'`,
`p_request_ip` from `x-forwarded-for`, `p_user_agent` from the request) — signature
`(uuid,text,text,integer,integer,text,text)`; Plan 1 adds no new personal data. `ERRORS.tool_failed.http` is 200; the
outer catch returns that generic JSON-RPC error rather than a 500 with details. Run the edge test → PASS.

- [ ] **Step 5: Enable the Task 10 E2E markers**

In `tests/mcp-e2e/isolation.test.mjs` and `tests/mcp-e2e/auth.test.mjs`, remove `{ todo: 'Task 10' }` from the
`site_id` denial, A1_NONE `-32004` and generic-error tests; `{ todo: 'Task 4/10' }` from the expired-key test; and
`{ todo: 'Task 9' }` from the poison test. Then:
```bash
bash scripts/mcp-test/apply-fixtures.sh
supabase functions serve mcp-server --env-file supabase/.env.mcp-test &
npm run test:mcp-e2e
```
Expected: all MCP E2E tests PASS (the `.env.mcp-test` from Task 1 sets `MCP_SITE_ALLOWLIST` to the three synthetic
sites). Stop `functions serve` afterwards.

- [ ] **Step 6: Run and commit**

```bash
npm run test:foundation
git add supabase/functions/_shared/mcp/pipeline.ts supabase/functions/_shared/mcp/errors.ts supabase/functions/mcp-server/index.ts tests/foundation/mcp-pipeline.test.mjs tests/foundation/mcp-server-edge.test.mjs tests/mcp-e2e
git commit -m "feat(mcp): single call pipeline and thin transport; execute_query removed; site allowlist"
```

---

## Task 11: public-api on the same auth and rate limit (spec §5.1, §8)

**Files:**
- Modify: `supabase/functions/public-api/index.ts`
- Create: `tests/foundation/public-api-auth.test.mjs`

- [ ] **Step 1: Read the current function**

Read `supabase/functions/public-api/index.ts` in full. Note: how it reads the key (header name), which RPCs it calls
(`validate_api_key`, `check_rate_limit`, `log_api_usage`), the resource switch and every place that returns
`error.message` or a resource name from the request.

- [ ] **Step 2: Failing test**

`tests/foundation/public-api-auth.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const KEY = 'ctq_' + 'b'.repeat(40);
function db({ perms = ['analytics:read'], rate = true, fail = false } = {}) {
  const ops = [];
  const { client } = mockDatabase((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: perms, rate_limit: 1000, expires_at: null }], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    if (op.rpc === 'check_rate_limit') throw new Error('old rate limit must not be used');
    return fail ? { data: null, error: { message: 'column "secret_col" does not exist' } } : { data: [], error: null };
  });
  return { ops, client };
}
const get = (path) => new Request(`https://x.test/functions/v1/public-api/${path}`, { headers: { authorization: `Bearer ${KEY}` } });

test('uses consume_rate_limit, not check_rate_limit', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  await h(get('page-views'));
  assert.ok(d.ops.some((o) => o.rpc === 'consume_rate_limit'));
});

test('rate limited → 429', async () => {
  const d = db({ rate: false }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('page-views'))).status, 429);
});

test('key without analytics:read → 403', async () => {
  const d = db({ perms: ['ga4:read'] }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('page-views'))).status, 403);
});

test('unknown resource and DB errors are generic', async () => {
  const d = db({ fail: true }); const h = await loadEdge('public-api', d.client, {});
  // A plain marker instead of '<script>x': the resource name is percent-encoded into the URL before the
  // function ever sees it, so asserting the raw '<script>' substring is absent proves nothing either way.
  const unknown = await (await h(get('UNKNOWN-RESOURCE-MARKER'))).text();
  assert.ok(unknown.includes('Unknown resource') && !unknown.includes('UNKNOWN-RESOURCE-MARKER'));
  const failed = await (await h(get('page-views'))).text();
  assert.ok(!failed.includes('secret_col'));
  assert.ok(failed.includes('Internal server error'));
});
```
Replace `page-views` with a resource name that exists in the switch (Step 1). Run → FAIL.

- [ ] **Step 3: Change the function**

1. Replace the inline key check and `check_rate_limit` call with:
```ts
import { authenticate } from '../_shared/mcp/principal.ts';
import { consumeRateLimit } from '../_shared/mcp/rate-limit.ts';
// …
const auth = await authenticate(req, supabase);
if ('error' in auth) return json({ error: auth.error === 'auth_unavailable' ? 'Service unavailable' : 'Invalid or missing API key' }, auth.error === 'auth_unavailable' ? 503 : 401);
const { principal } = auth;
if (!principal.permissions.has('analytics:read')) return json({ error: 'Forbidden' }, 403);
const rate = await consumeRateLimit(supabase, principal.keyId, 1, principal.rateLimit);
if (rate === 'rate_limited') return json({ error: 'Rate limit exceeded' }, 429);
if (rate !== 'ok') return json({ error: 'Service unavailable' }, 503);
```
   `authenticate(req, client, now?)` (Task 8) reads the `Authorization` header itself and returns
   `{ principal } | { error }` — public-api is Bearer-only today (confirmed in Step 1), so drop any `x-api-key`
   fallback the function currently has rather than carrying it forward. `consumeRateLimit(client, keyId, cost, limit, timeoutMs?)`
   (Task 8) is called with `principal.keyId` and `principal.rateLimit`, not the `principal` object itself.
   `X-RateLimit-Limit` on the response (today built from `apiKey.rate_limit`) becomes `principal.rateLimit`.
   `json` is the function's existing response helper.
2. Replace every place that sets the site from the request with `principal.primarySiteId`; a `site_id` query parameter
   that differs → 403 `{ error: 'Forbidden' }`.
3. Unknown resource → `json({ error: 'Unknown resource' }, 404)` (no echo).
4. Outer catch and every `error.message` return → `console.error(...)` + `json({ error: 'Internal server error' }, 500)`.
5. Keep the `log_api_usage` call as it is (same argument names as today — do not change it to Task 10's `index.ts` shape).

Run the test → PASS. `npm run test:foundation` → PASS.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/public-api/index.ts tests/foundation/public-api-auth.test.mjs
git commit -m "fix(public-api): shared key auth, atomic rate limit, generic errors"
```

---

## Task 12: Generated tool docs and dashboard list (spec §4.3, §10)

**Files:**
- Create: `scripts/gen-mcp-docs.mjs`, `src/lib/mcp-tools.generated.ts` (generated), `tests/foundation/mcp-docs.test.mjs`
- Modify: the MCP `SKILL.md` (path found in Step 1), `package.json` (`build`)

- [ ] **Step 1: Locate and prepare SKILL.md**

```bash
git ls-files | grep -i 'skill.md' | grep -i mcp
```
In that file: delete the `execute_query` bullet (around line 102), delete §11 about SQL execution (around lines
255–264) and any pricing text that has no source in the repo. Put marker pairs where the tool list lives:
`# mcp-tools:start` / `# mcp-tools:end` inside the YAML frontmatter `description`-adjacent comment block, and
`<!-- mcp-tools:start -->` / `<!-- mcp-tools:end -->` around the tool reference section in the body.

- [ ] **Step 2: Failing drift test**

`tests/foundation/mcp-docs.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { MCP_TOOL_COUNT, MCP_TOOL_GROUPS } from '../../src/lib/mcp-tools.generated.ts';

test('generated docs are in sync', () => {
  execFileSync(process.execPath, ['scripts/gen-mcp-docs.mjs', '--check'], { stdio: 'pipe' });
});

test('dashboard list matches the catalog', () => {
  // Both sides filtered to status === 'live': the CATALOG can carry 'beta' tools that the generated docs and
  // dashboard list intentionally omit, and an unfiltered right-hand side would break on the first one.
  const liveNames = CATALOG.filter((t) => t.status === 'live').map((t) => t.name).sort();
  assert.equal(MCP_TOOL_COUNT, liveNames.length);
  assert.deepEqual(MCP_TOOL_GROUPS.flatMap((g) => g.tools.map((t) => t.name)).sort(), liveNames);
});

test('no SQL execution or unsourced pricing is advertised', () => {
  const skill = readFileSync(process.env.MCP_SKILL_PATH ?? new URL('../../SKILL_PATH_FROM_STEP_1', import.meta.url), 'utf8');
  assert.ok(!/execute_query/.test(skill));
  assert.ok(!/\$\d|€\d|\d+\s?kr\b/i.test(skill));
});
```
Replace `SKILL_PATH_FROM_STEP_1` with the repo-relative path found in Step 1 (and drop the env fallback). Run → FAIL.

- [ ] **Step 3: `scripts/gen-mcp-docs.mjs`**

```js
// Generates the MCP tool list in SKILL.md and src/lib/mcp-tools.generated.ts from the catalog.
// `--check` fails on drift (run at the start of `npm run build`).
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CATALOG } from '../supabase/functions/_shared/mcp/catalog.ts';

const SKILL = 'SKILL_PATH_FROM_STEP_1';
const TS = 'src/lib/mcp-tools.generated.ts';
const live = CATALOG.filter((t) => t.status === 'live');
const groups = [...new Set(live.map((t) => t.group))].map((g) => ({
  group: g, tools: live.filter((t) => t.group === g).map((t) => ({ name: t.name, title: t.title, costUnits: t.costUnits, permission: t.permission })),
}));

function between(text, start, end, body) {
  const a = text.indexOf(start), b = text.indexOf(end);
  if (a < 0 || b < a) throw new Error(`markers ${start} / ${end} missing in ${SKILL}`);
  return text.slice(0, a + start.length) + '\n' + body + '\n' + text.slice(b);
}

export function render(skillText) {
  const front = live.map((t) => `#   ${t.name}`).join('\n');
  const ref = groups.map((g) => `### ${g.group}\n\n` + g.tools.map((t) => {
    const m = live.find((x) => x.name === t.name);
    return `- \`${t.name}\` — ${m.description} (${t.costUnits} unit${t.costUnits === 1 ? '' : 's'}, \`${t.permission}\`)`;
  }).join('\n')).join('\n\n');
  const skill = between(between(skillText, '# mcp-tools:start', '# mcp-tools:end', front), '<!-- mcp-tools:start -->', '<!-- mcp-tools:end -->', ref);
  const ts = `// Generated by scripts/gen-mcp-docs.mjs from supabase/functions/_shared/mcp/catalog.ts. Do not edit.\n` +
    `export const MCP_TOOL_GROUPS = ${JSON.stringify(groups, null, 2)} as const;\n` +
    `export const MCP_TOOL_COUNT = ${live.length};\n`;
  return { skill, ts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const current = { skill: readFileSync(SKILL, 'utf8'), ts: (() => { try { return readFileSync(TS, 'utf8'); } catch { return ''; } })() };
  const next = render(current.skill);
  if (next.skill === current.skill && next.ts === current.ts) console.log('mcp docs in sync');
  else if (process.argv.includes('--check')) { console.error('mcp docs out of sync: run node scripts/gen-mcp-docs.mjs'); process.exit(1); }
  else { writeFileSync(SKILL, next.skill); writeFileSync(TS, next.ts); console.log('mcp docs written'); }
}
```
`as const` in a `.ts` file is fine for Vite; Node type stripping also accepts it. Run
`node scripts/gen-mcp-docs.mjs`, then the test → PASS.

- [ ] **Step 4: Build gate**

In `package.json` `build`, insert after `node scripts/gen-sentrisk-pages.mjs --check`:
`&& node scripts/gen-mcp-docs.mjs --check`. Run `npm run build` → succeeds.

- [ ] **Step 5: Commit**

```bash
git add scripts/gen-mcp-docs.mjs src/lib/mcp-tools.generated.ts tests/foundation/mcp-docs.test.mjs package.json SKILL_PATH_FROM_STEP_1
git commit -m "docs(mcp): tool list generated from the catalog; execute_query and pricing removed"
```

---

## Task 13: Dashboard — permissions, expiry, tool list, recent calls (spec §5.4, §10)

**Files:**
- Modify: `src/components/dashboard/ApiKeyManager.tsx` (path: `git ls-files | grep ApiKeyManager`)
- Modify: `src/components/dashboard/MCPServerConfig.tsx`
- Create: `tests/foundation/mcp-dashboard.test.mjs`

- [ ] **Step 1: Failing static test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const file = (name) => readFileSync(execSync(`git ls-files "*${name}"`).toString().trim().split('\n')[0], 'utf8');

test('ApiKeyManager creates analytics:read keys and offers expiry', () => {
  const s = file('ApiKeyManager.tsx');
  assert.match(s, /'analytics:read'/);
  assert.match(s, /expires_at/);
  assert.ok(!/sql:execute|'write'|'admin'/.test(s));
});

test('MCPServerConfig reads the generated list and recent calls', () => {
  const s = file('MCPServerConfig.tsx');
  assert.match(s, /mcp-tools\.generated/);
  assert.match(s, /get_mcp_recent_calls/);
  assert.ok(!/TOOL_GROUPS\s*=\s*\[/.test(s));
  assert.ok(!/useState\(22\)/.test(s));
  assert.ok(!/execute_query/.test(s));
});
```
Run → FAIL.

- [ ] **Step 2: ApiKeyManager**

No permission or expiry UI exists on disk today (Step 1's static test is new ground, not a replacement) — add:
```tsx
// Global Constraint 10: the DB value stays 'read' (new keys included); this is the name it maps to for display
// and for alignment with Task 8's permission names (ToolMeta.permission === 'analytics:read').
const PERMISSION_NAME = 'analytics:read';
const PERMISSION_LABEL = 'Analytics (read)';
const EXPIRY_OPTIONS = [
  { value: 'never', label: 'Never', days: null },
  { value: '30', label: '30 days', days: 30 },
  { value: '90', label: '90 days', days: 90 },
  { value: '365', label: '1 year', days: 365 },
] as const;
```
There is no `PERMISSION_OPTIONS` selector: Plan 1 has exactly one permission, and `ga4:read` is hidden entirely (not
shown as a disabled choice) until Plan 2 wires it up (spec §5.7 — it only appears once GA4 is connected). Render
`PERMISSION_LABEL` as a fixed, non-editable line next to the expiry picker — nothing to choose from yet.
Default expiry `'90'`. In the insert, keep the permission hardcoded exactly as it is today:
```ts
const days = EXPIRY_OPTIONS.find((o) => o.value === expiry)?.days ?? null;
const expires_at = days ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
// .insert({ …existing fields…, permissions: ['read'], expires_at })
```
`permissions: ['read']` is the existing hardcoded value, unchanged (Global Constraint 10: the stored value stays
`'read'`, never renamed to `'analytics:read'` in the database).
Show `expires_at` in the key list ("Expires 2027-03-07" / "No expiry"); an expired key gets an "Expired" badge.
Existing keys with `['read']` display as `PERMISSION_LABEL` (same mapping, Global Constraint 10).

- [ ] **Step 3: MCPServerConfig**

1. Delete the local `TOOL_GROUPS` constant (line 33 on disk, not ~221) and `useState(22)` (line 137 on disk, not
   ~240); import `MCP_TOOL_GROUPS`, `MCP_TOOL_COUNT` from `@/lib/mcp-tools.generated` and render each group's tools
   with `{t.costUnits} unit(s)` (re-locate the render block from today's file — the line numbers above shift once
   the two deletions land).
2. Add a "Recent calls" card. This component has no `selectedSite` prop — the site is derived from `selectedKey`
   (the currently selected API key) — and does not import `useQuery` today, so add the import:
```tsx
import { useQuery } from '@tanstack/react-query';
// …
const { data: recent } = useQuery({
  queryKey: ['mcp-recent-calls', selectedKey?.site_id],
  enabled: !!selectedKey?.site_id,
  queryFn: async () => {
    const { data, error } = await supabase.rpc('get_mcp_recent_calls', { p_site_id: selectedKey!.site_id, p_limit: 20 });
    if (error) throw error;
    return data ?? [];
  },
});
```
   If `selectedKey` is not the exact name holding the site id in this component, use the one it has (confirm in
   Step 1's read of the file) — it is `selectedKey.site_id`, not a `selectedSite` prop. An existing direct
   `supabase.rpc(...)` + local state pattern (no `useQuery`) is an acceptable alternative if that is what the rest
   of the file already does — match the file's existing data-fetching style rather than introducing `useQuery` as
   the only one of its kind.
   Table columns: time, tool, outcome (badge: ok green, denied_*/rate_limited amber, error red), duration ms, rows.
   Empty state: "No MCP calls yet."
3. Remove any remaining `execute_query` text.

Run the test → PASS. `npx tsc --noEmit -p tsconfig.app.json` (the build skips tsc) → no new errors in the two files.
Manual check in `npm run dev`: create a key (analytics:read, 30 days), see it listed with the date; MCP page shows 22
tools in 5 groups.

- [ ] **Step 4: Commit**

```bash
git add src/components/dashboard/ApiKeyManager.tsx src/components/dashboard/MCPServerConfig.tsx tests/foundation/mcp-dashboard.test.mjs
git commit -m "feat(dashboard): analytics:read keys with expiry, generated MCP tool list, recent calls"
```

---

## Task 14: Close the suite and write the rollout runbook (spec §9, §11)

**Files:**
- Create: `tests/foundation/mcp-no-todo.test.mjs`, `docs/runbooks/mcp-plan1-rollout.md`
- Modify: any remaining `todo` markers in `tests/mcp-e2e/*.test.mjs` and `supabase/tests/database/mcp_*.test.sql`

- [ ] **Step 1: No open markers**

```js
// The isolation suite is the gate for external customers (spec §11): no test in it may stay todo/skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { SKIP_REASON } from '../../tests/mcp-e2e/env.mjs';

const dirs = ['tests/mcp-e2e', 'supabase/tests/database'];
// `todo_start(` is pgTAP's "mark every following test todo until todo_end()" call — the plain `todo` forms above
// do not catch it. The one allowed skip reason comes from env.mjs itself (SKIP_REASON), not a hardcoded guess, so
// this test cannot drift from what the "no local stack" guard actually says.
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const forbidden = new RegExp(`\\btodo\\s*:|\\.todo\\(|SELECT\\s+todo\\(|todo_start\\(|\\bskip\\s*:\\s*'(?!${escapeRe(SKIP_REASON)})`, 'i');
test('MCP security suites have no todo or skipped tests', () => {
  for (const d of dirs) for (const f of readdirSync(d)) {
    if (!/^(mcp|isolation|auth|rate-limit)/.test(f)) continue;
    const s = readFileSync(`${d}/${f}`, 'utf8');
    assert.ok(!forbidden.test(s), `${d}/${f}`);
  }
});
```
(`skip` stays allowed only for exactly `SKIP_REASON`, the "no local stack" guard from `tests/mcp-e2e/env.mjs`, which
is off in CI; any other skip reason fails the test.) Remove the remaining markers, then run:
```bash
npm run test:foundation
bash scripts/mcp-test/apply-fixtures.sh && supabase test db
npm run test:mcp-e2e
```
Expected: all PASS, 0 todo.

- [ ] **Step 2: `docs/runbooks/mcp-plan1-rollout.md`**

```markdown
# MCP Plan 1 rollout

Shared production database: other apps use it. Every step is reversible except where noted.

1. **Green suite on main.** `foundation-tests` and `mcp-local-stack` both green on the merge commit.
2. **Permission pre-check** (read-only, SQL editor):
   `select p, count(*) from api_keys, unnest(permissions) p group by p;`
   Every value must be `read`, `analytics:read` or `ga4:read`, or `api_keys_permissions_known` fails the push.
   Anything else: stop and decide with Daniel per key.
3. **Grant inventory before:** run `scripts/mcp-test/inventory-grants.sql` against prod (read-only), save the output
   outside the repo.
4. **Dry run:** `supabase db push --remote --dry-run` — exactly `20261224000001`–`20261224000003` pending.
5. **Push:** `supabase db push --remote --yes`.
6. **Grant inventory after:** run the same script; diff. Expected changes only on `validate_api_key`, `log_api_usage`,
   `consume_rate_limit`, `get_mcp_recent_calls`, `mcp_retention`, `mcp_rate_buckets`, `mcp_tool_calls`.
7. **Secret first, then deploy:** `supabase secrets set MCP_SITE_ALLOWLIST=<Expandtalk site ids, comma-separated>`
   (unset = nobody), then `supabase functions deploy mcp-server public-api`.
8. **Shared callers still work:** call `sentrisk-api` once with its key (it uses `validate_api_key` and
   `log_api_usage`); expect 200.
9. **Smoke:** with an Expandtalk key: `tools/list` (22 tools), one `tools/call`, a call with another `site_id`
   (`-32005`), then `select * from mcp_tool_calls order by created_at desc limit 5` shows the rows.
10. **Opening for external customers** = removing or widening `MCP_SITE_ALLOWLIST`. Separate decision by Daniel,
    after the suite has stayed green and the inventory diff is reviewed. Not part of this rollout.

Rollback: `supabase functions deploy` of the previous `mcp-server` commit restores the old server; the new tables and
functions can stay (nothing else reads them). `validate_api_key` v2 keeps the old columns, so old callers work.
```
Replace "Daniel" with the role name if the runbook template elsewhere uses roles — it is the owner's own name, not a
customer's, and appears in CLAUDE.md already.

- [ ] **Step 3: Commit**

```bash
git add tests/foundation/mcp-no-todo.test.mjs docs/runbooks/mcp-plan1-rollout.md tests/mcp-e2e supabase/tests/database
git commit -m "test(mcp): close the isolation suite; plan 1 rollout runbook"
```

---

## Self-review

**Spec coverage**

| Spec | Task |
|---|---|
| §3 permissions model, `analytics:read`, CHECK | 4, 8, 13 |
| §4 catalog as single source, docs, dashboard | 9, 12, 13 |
| §5.1 one pipeline, fixed order | 10, 11 |
| §5.2 site scope from the key, no handler client | 9 (scoped-db + static test) |
| §5.3 atomic rate buckets, fail closed, no overshoot | 5, 8, 10 |
| §5.4 audit table, retention, owner read | 6, 10, 13 |
| §5.5 output privacy | 7, 9 |
| §5.6 generic errors | 7, 10, 11 |
| §8 execute_query removed | 9, 10, 12 |
| §9 local stack, other-app grants fixture, pgTAP, E2E, CI | 1, 2, 14 |
| §11 Plan 1 behind Expandtalk-only allowlist | 10, 14 |

**Security constraints from the request**
- No external customer gets a new function before isolation is verified: `MCP_SITE_ALLOWLIST` fails closed (unset =
  nobody); opening it is a separate step after Task 14's no-todo gate.
- PUBLIC privileges: every new function goes through the DO-loop REVOKE from PUBLIC/anon/authenticated (Global
  Constraint 2); Task 1's inventory covers effective grants, memberships, SECURITY DEFINER functions and default
  privileges, and the fixture simulates another app's default privileges in `public`.
- RLS stays the barrier: new tables have RLS on with no anon/authenticated policy; the scoped DB and input validation
  are additional layers, not replacements. No SQL execution path exists after Plan 1.

**Placeholder scan:** `'…'` in Task 9 Step 3 is an explicit copy instruction (verbatim existing descriptions), and
`SKILL_PATH_FROM_STEP_1` is resolved by a command in Task 12 Step 1. No other placeholders.

**Type consistency:** `Principal`, `ScopedDb`, `ToolMeta`, `ErrorCode`, `AuditOutcome` are defined once in Task 7/8 and
used unchanged in 9–11. Where a later task depends on a harness name (`op.rpc`, `op.payload`, `loadEdge` options) it
says to use the Task 3 names.
