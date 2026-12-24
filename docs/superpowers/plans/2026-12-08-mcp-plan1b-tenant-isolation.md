# MCP Plan 1b — DB-enforced tenant isolation (minted per-request JWT)

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to carry this plan out task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

Status: **built 2026-12-24** (runbook `docs/runbooks/mcp-tenant-isolation.md`); live once `MCP_JWT_SECRET` is set.
Deviations: migrations are `20261231200048`/`49`; ownership is `api_keys.created_by = sites.user_id`; `funnels` and
`conversion_events` are covered too, `funnel_analytics` no longer exists; `get_funnel_report` replaces
`funnel_report_core` and runs through the minted client; HS256 only, no ES256 path.

Original status: plan · 2026-12-08 · priority **P0** (blocks the first external allowlist id) · depends on Plan 1
(#237, live) and #244 (live)

**Goal:** an MCP tool can only read rows of the one site its key is bound to, and Postgres enforces it, not only
`ScopedDb`. The service role leaves the MCP read path.

**Spec:** `docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md` (P0, option A; B = SECURITY INVOKER `mcp.*` RPCs is
the fallback; E = a dedicated `mcp_reader` role is the long-term target) and `2026-12-06-mcp-architecture-design.md`
(§4 threat model, §5 principal).

**Out of scope:** OAuth (Plan 4), new tools (Plan 5), GA4 (Plan 2), SQL (Plan 3), the `mcp_reader` role.

---

## 1. Feasibility verdict: A is feasible

Evidence (read-only checks, 2026-12-08):

| Fact | Evidence |
|---|---|
| The project signs only with the **legacy HS256 secret** | `GET /auth/v1/.well-known/jwks.json` → `{"keys":[]}`; the anon key header is `alg: HS256` |
| The Edge runtime has **no** JWT secret | `supabase secrets list`: `SUPABASE_URL`, `_ANON_KEY`, `_SERVICE_ROLE_KEY`, `_DB_URL`, `_JWKS`, `_PUBLISHABLE_KEYS`, `_SECRET_KEYS`, no `*_JWT_SECRET` |
| We can add one, but not under `SUPABASE_*` | Supabase docs: "A secret name can't start with `SUPABASE_`" → `MCP_JWT_SECRET` |
| PostgREST trusts any token signed with the project secret and sets `request.jwt.claims` from it | `auth.uid()` / `auth.jwt()` read that setting; the existing owner RLS runs unchanged |
| Asymmetric alternative exists | JWT signing keys: a key can be created "by importing a private key or setting a shared secret yourself" as standby; migrating keeps non-expired legacy tokens valid. Not yet proven that PostgREST accepts an imported key → Task 0 |
| The local stack has a known JWT secret | `supabase status -o env` prints `JWT_SECRET`; CI (`mcp-local-stack.yml`) can prove mint + RLS end to end |
| All 14 tables MCP reads have RLS + one permissive owner SELECT policy | prod `pg_policies`, 2026-12-08 (§3) |

Two signing paths (owner decision D1):

1. **HS256 now:** copy the legacy secret from Dashboard → JWT Keys into an Edge secret `MCP_JWT_SECRET`. Blast radius
   equals the service role key already in the same env (both can act as any role). It breaks if the legacy secret is
   ever revoked during a signing-keys migration; the runbook lists that.
2. **ES256 later (preferred target):** migrate to JWT signing keys, import our own P-256 private key as standby,
   sign with its `kid`. The Edge function then holds a key that can only be used for tokens we choose to mint, and
   rotation does not touch the dashboard's keys. Needs the Task 0 proof on a staging project.

The code supports both (`MCP_JWT_SECRET` or `MCP_JWT_PRIVATE_KEY` + `MCP_JWT_KID`); only one is set in prod.
Fall back to B only if the owner rejects both paths.

## 2. Design

Per tool call, after `authenticate` + `authorize`:

```
service-role client ── validate_api_key, mcp_mint_subject, consumeRateLimit, recordToolCall, log_api_usage  (writes + auth)
minted client       ── ScopedDb → every tool read                                                          (reads)
```

Minted token claims: `role: 'authenticated'`, `sub: <key owner>`, `aud: 'authenticated'` (Task 0 checks whether
PostgREST accepts `aud: 'cortiq-mcp'`; if it does, use that), `iss: 'cortiq-mcp'`, `iat`, `exp = iat + 60`,
`cortiq_site: <site uuid>`, `cortiq_principal: <api key id>`, `jti`. The token is built in memory per call, used
only as `Authorization` on a supabase-js client created with the **anon** key as `apikey`, and never logged,
returned, cached across calls or put in an error message.

Postgres:

- Existing permissive owner policies stay → the minted token sees at most what the owner sees.
- New RESTRICTIVE SELECT policy per table: `mcp_claim_site() IS NULL OR <site column> = mcp_claim_site()` → a token
  with the claim sees one site. Dashboard tokens have no claim → no change for them.
- New RESTRICTIVE INSERT/UPDATE/DELETE policies: `mcp_claim_site() IS NULL` → a minted token can never write.
- `mcp_claim_site()` returns null only when the claim is **absent**; present-but-null or empty maps to the nil uuid
  (matches nothing), malformed raises (the query fails closed).

`ScopedDb` stays as the first layer (explicit `site_id` filter, `()*` rejection, issued-session-id check). It now
wraps the minted client, so a ScopedDb bug no longer reaches another tenant.

**Service role stays, explicitly, for:** `validate_api_key` (the key is the credential; no user exists yet),
`mcp_mint_subject` (new), `consumeRateLimit` (`mcp_rate_buckets`), `recordToolCall` (`mcp_tool_calls`),
`log_api_usage`, and `allowlisted()` (reads an env var, no DB). Tools and `scoped-db.ts` never receive it
(static test, Task 6).

## 3. Tables and policy expressions (prod, 2026-12-08)

| Table | Site column | Restrictive SELECT expression |
|---|---|---|
| `sites` | `id` | `id = mcp_claim_site()` |
| `tracking_sessions`, `page_views`, `ai_agent_sessions`, `ai_agent_journey_steps`, `ai_bot_traffic`, `ai_search_traffic`, `behavioral_incidents`, `heatmap_data`, `link_click_counts`, `web_vitals`, `form_sessions`, `funnel_analytics` | `site_id` | `site_id = mcp_claim_site()` |
| `user_interactions` | none | `EXISTS (SELECT 1 FROM page_views pv WHERE pv.id = user_interactions.page_view_id AND pv.site_id = mcp_claim_site())` (D4: or add `site_id`) |
| `conversion_events` | `site_id` | only if public-api is in scope (D3) |

`authenticated` holds INSERT grants on all of them; write policies exist only on `sites` (3) and
`behavioral_incidents` (UPDATE). The write-deny policies are defence in depth for every table in the list.

The implementer re-reads `pg_policies` for these tables before writing the migration (step 2.1) and stops if a
table has gained a second permissive SELECT policy or lost RLS.

## 4. Migrations

Numbers start at `20261231100001` (`20261230000001` and `20261231000001+` are taken; `20261226*` and `20261228*` are
reserved for Plans 2 and 3).

| File | Content |
|---|---|
| `20261231100001_mcp_mint_subject.sql` | `mcp_claim_site()`, `mcp_mint_subject(p_key_id uuid, p_site_id uuid)` |
| `20261231100002_mcp_claim_select_policies.sql` | RESTRICTIVE SELECT on the §3 tables |
| `20261231100003_mcp_claim_write_deny.sql` | RESTRICTIVE INSERT/UPDATE/DELETE on the §3 tables |

---

## Task 0: Feasibility proof (spike, no prod)

**Files:** `scripts/mcp-test/mint-spike.mjs` (temporary, deleted in Task 5), notes in the PR description.

- [ ] 0.1 Start the local stack (`bash scripts/mcp-test/start-stack.sh start`), apply fixtures, read `JWT_SECRET`
  from `start-stack.sh env`.
- [ ] 0.2 In the spike, sign an HS256 token with Web Crypto (claims from §2, `sub` = fixture owner A, no
  `cortiq_site` yet) and call `GET /rest/v1/page_views?select=site_id` with `apikey: ANON_KEY`. Expect A1 + A2 rows.
- [ ] 0.3 Repeat with `aud: 'cortiq-mcp'`. Record whether PostgREST accepts it. Pick the `aud` for §2 from the result.
- [ ] 0.4 Sign with a wrong secret → expect 401 `PGRST301`. Sign with `exp` in the past → expect 401.
- [ ] 0.5 ES256 (only if D1 = path 2): on a **staging** project, not prod, migrate to signing keys, import a P-256
  key as standby, mint with its `kid`, repeat 0.2. If PostgREST rejects it, D1 falls back to path 1.
- [ ] 0.6 Write the results (accepted `aud`, error codes) into the PR description. Stop and report if 0.2 fails.

## Task 1: `mcp_claim_site()` and `mcp_mint_subject()`

**Files:** `supabase/migrations/20261231100001_mcp_mint_subject.sql`,
`supabase/tests/database/mcp_mint_subject.test.sql`.

- [ ] 1.1 Write the pgTAP test first (fails: functions missing):
  - `mcp_claim_site()` is null with no claims; returns the uuid with `{"cortiq_site":"<A1>"}`; returns the nil uuid
    for `{"cortiq_site":null}` and `{"cortiq_site":""}`; raises for `{"cortiq_site":"x"}`.
  - `mcp_mint_subject(A1 key, A1)` → owner A's id; for an inactive key, an expired key, a key bound to another site,
    a site the owner lost access to, a banned user (`auth.users.banned_until > now()`) or a deleted user
    (`deleted_at` set) → null.
  - EXECUTE on `mcp_mint_subject` for `service_role` only; none for `anon`, `authenticated`, `PUBLIC`.
- [ ] 1.2 Write the migration:

```sql
CREATE OR REPLACE FUNCTION public.mcp_claim_site() RETURNS uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN (auth.jwt()) ? 'cortiq_site'
    THEN coalesce(nullif(auth.jwt()->>'cortiq_site', '')::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
  END
$$;
GRANT EXECUTE ON FUNCTION public.mcp_claim_site() TO anon, authenticated, service_role;

-- Who the minted token acts as. Null = refuse to mint. Re-checked on every call, so a revoked key,
-- a removed org member or a banned user stops working within one request.
CREATE OR REPLACE FUNCTION public.mcp_mint_subject(p_key_id uuid, p_site_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT k.user_id
  FROM public.api_keys k
  JOIN auth.users u ON u.id = k.user_id
  JOIN public.sites s ON s.id = p_site_id
  WHERE k.id = p_key_id AND k.site_id = p_site_id AND k.is_active
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND (s.user_id = k.user_id
         OR (s.organization_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM public.organization_members m
               WHERE m.organization_id = s.organization_id AND m.user_id = k.user_id)))
$$;
REVOKE ALL ON FUNCTION public.mcp_mint_subject(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_mint_subject(uuid, uuid) TO service_role;
```

  Before writing: check the real `api_keys` column names (`user_id`, `site_id`, `is_active`, `expires_at`) and the
  org-membership table and columns that `is_org_member()` uses, and mirror `is_org_member()` exactly (after #243's
  fix). Adjust the SQL above to match; the test from 1.1 decides.
- [ ] 1.3 `supabase test db` → green. Commit.

## Task 2: RESTRICTIVE SELECT policies

**Files:** `supabase/migrations/20261231100002_mcp_claim_select_policies.sql`,
`supabase/tests/database/mcp_claim_isolation.test.sql`, `supabase/tests/fixtures/mcp-synthetic.sql` (add rows if a
§3 table has none for A2/B1).

- [ ] 2.1 Re-read prod policies (read-only):
  `supabase db query --remote --read-only "select tablename, policyname, permissive, cmd from pg_policies where schemaname='public' and tablename in (…§3…) order by 1,2"`.
  Stop if it differs from §3.
- [ ] 2.2 Write the pgTAP test first. For each §3 table, as `authenticated` with
  `request.jwt.claims = {"sub": A, "role": "authenticated", "cortiq_site": A1}`:
  - every row returned has the A1 site (A2 rows exist and are owned by A, so this proves the claim, not owner RLS,
    is what filters);
  - `count(*)` equals the fixture's A1 count (not zero; guards against a vacuous pass);
  - with `cortiq_site: B1` (a site A does not own) → 0 rows (owner RLS still applies under the claim).
  - **No dashboard regression:** with `{"sub": A, "role": "authenticated"}` (no claim) the counts equal A1 + A2, the
    same as before the migration (store the pre-migration counts in the test as fixture constants).
- [ ] 2.3 Write the migration, one statement per table, generated from one list in the file:

```sql
CREATE POLICY mcp_claim_site_select ON public.page_views AS RESTRICTIVE FOR SELECT TO public
  USING ((SELECT public.mcp_claim_site()) IS NULL OR site_id = (SELECT public.mcp_claim_site()));
-- sites: USING (… OR id = (SELECT public.mcp_claim_site()))
-- user_interactions: USING (… OR EXISTS (SELECT 1 FROM public.page_views pv
--   WHERE pv.id = user_interactions.page_view_id AND pv.site_id = (SELECT public.mcp_claim_site())))
```

  `(SELECT …)` makes Postgres evaluate the claim once per query (initplan), not per row.
- [ ] 2.4 `supabase test db` → green. Run `EXPLAIN` for the dashboard's heaviest read (`get_overview` or the
  page_views list) as owner A before and after; note any plan change in the PR. Commit.

## Task 3: RESTRICTIVE write-deny for minted tokens

**Files:** `supabase/migrations/20261231100003_mcp_claim_write_deny.sql`,
`supabase/tests/database/mcp_claim_readonly.test.sql`.

- [ ] 3.1 Test first: with the A1 claim, INSERT into every §3 table, UPDATE `sites` and `behavioral_incidents`, and
  DELETE from `sites` all fail (`42501` or 0 rows affected, asserted per statement). Without the claim, owner A's
  existing dashboard writes (`sites` UPDATE, `behavioral_incidents` UPDATE) still succeed.
- [ ] 3.2 Migration: per table, three RESTRICTIVE policies
  (`FOR INSERT WITH CHECK`, `FOR UPDATE USING … WITH CHECK`, `FOR DELETE USING`) with
  `(SELECT public.mcp_claim_site()) IS NULL`.
- [ ] 3.3 `supabase test db` → green. Commit.

## Task 4: Mint module

**Files:** `supabase/functions/_shared/mcp/mint.ts`, `tests/foundation/mcp-mint.test.mjs`.

- [ ] 4.1 Test first (node, Web Crypto, no network):
  - `signMcpToken({ secret }, claims, now)` → three base64url parts; header `{alg:'HS256',typ:'JWT'}`; payload has
    exactly the §2 claims; `exp - iat === 60`; verifying with the same secret passes, with another secret fails.
  - ES256 variant with a generated P-256 key: header has `kid`, signature verifies with the public key.
  - `ttlSeconds > 60` throws; missing `sub`/`cortiq_site`/`cortiq_principal` throws.
  - `mintClient(...)` refuses (returns `{ error: 'mint_refused' }`) when `mcp_mint_subject` returns null or errors.
  - After minting, a self-check `select id from sites where id = <site>` through the minted client must return
    exactly one row; otherwise `mint_refused`.
  - The token string never appears in thrown errors or in the returned object (assert on `JSON.stringify` and on
    `String(err)` for every error path).
- [ ] 4.2 Implement:

```ts
// Per-request credential for tool reads (Plan 1b). Never returned, logged or reused across calls.
export type MintKey = { secret: string } | { privateKeyJwk: JsonWebKey; kid: string };
export const MCP_TOKEN_TTL_S = 60;

export function mintKeyFromEnv(env: (k: string) => string | undefined): MintKey | null; // MCP_JWT_SECRET | MCP_JWT_PRIVATE_KEY + MCP_JWT_KID
export async function signMcpToken(key: MintKey, claims: McpClaims, now?: Date): Promise<string>;
export async function mintClient(opts: {
  service: DbClient; key: MintKey; url: string; anonKey: string;
  keyId: string; siteId: string; create: typeof createClient; now?: Date;
}): Promise<{ client: DbClient } | { error: 'mint_refused' | 'mint_unavailable' }>;
```

  `mintClient` calls `mcp_mint_subject` on `service`, signs, then calls
  `create(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } })`,
  and runs the self-check.
- [ ] 4.3 Tests green. Commit.

## Task 5: Wire the pipeline

**Files:** `supabase/functions/mcp-server/index.ts`, `supabase/functions/_shared/mcp/pipeline.ts`,
`supabase/functions/_shared/mcp/types.ts`, `tests/foundation/mcp-pipeline.test.mjs`,
`supabase/.env.mcp-test`, delete `scripts/mcp-test/mint-spike.mjs`.

- [ ] 5.1 Test first (`mcp-pipeline.test.mjs`): a fake `mint` that records calls; assert `scopedDb` receives the
  minted client and never the service client; a `mint_refused` result returns the same JSON-RPC error shape as
  `denied_site` (no detail that tells a key holder why) and is recorded in `mcp_tool_calls` as `denied_mint`;
  `mint_unavailable` maps to the existing `auth_unavailable` error.
- [ ] 5.2 `pipeline.ts`: `callTool` takes `{ service, mint }`; after `authorize` it calls `mint(principal, siteId)`
  and passes the result to `scopedDb(minted, siteId, meta.tables)`. `consumeRateLimit` and `recordToolCall` keep
  `service`. Add a comment block listing exactly what still uses the service role (§2).
- [ ] 5.3 `index.ts`: rename `client` → `service`; build `mintKey` once from env; if `mintKey` is null, every tool
  call returns `auth_unavailable` (fail closed, never fall back to the service client). Add `denied_mint` to the
  `mcp_tool_calls` outcome CHECK if it has one (check `20261207*` migrations; if a CHECK change is needed it goes
  in `20261231100004`).
- [ ] 5.4 `.env.mcp-test`: add `MCP_JWT_SECRET` (the local stack's default secret, which is public and not a
  credential). CI's `start-stack.sh env` already exports it; check the served function sees it.
- [ ] 5.5 Foundation tests green. Commit.

## Task 6: Static guard (BLOCKS-LAUNCH)

**Files:** `tests/foundation/mcp-no-service-role-reads.test.mjs`.

- [ ] 6.1 Test, failing before Task 5:
  - No file under `_shared/mcp/tools/`, `_shared/mcp/scoped-db.ts` or `_shared/mcp/catalog.ts` contains
    `SERVICE_ROLE`, `service_role`, `createClient` or `Deno.env`.
  - In `pipeline.ts`, the argument passed to `scopedDb(` is the minted client identifier, not `service`.
  - Every `readAll(` / `readAllIn(` call in `scoped-db.ts` and tools passes an explicit max argument.
  - No tool file calls `.rpc(`. If one ever does, the test requires the function name to appear in an
    `MCP_RPCS` list in `_shared/mcp/rpcs.ts`, and `supabase/tests/database/mcp_rpc_claim.test.sql` must contain a
    case for it (see Task 8).
- [ ] 6.2 Green after Task 5. Commit.

## Task 7: E2E cross-site through the real stack (BLOCKS-LAUNCH)

**Files:** `tests/mcp-e2e/minted-isolation.test.mjs`, `tests/mcp-e2e/fixtures.mjs`.

- [ ] 7.1 Tests (run in `mcp-local-stack.yml`, fail in CI if env is missing, as today):
  - Import `signMcpToken` from `_shared/mcp/mint.ts` (node 24 strips types; Web Crypto only) and mint for A1 with the
    local `JWT_SECRET`. `GET /rest/v1/<table>?select=*` **without any site filter** for every §3 table → only A1 rows,
    and ≥1 row per table that has A1 fixtures.
  - Same token: `POST /rest/v1/page_views` → 401/403; `PATCH /rest/v1/sites?id=eq.<A1>` → no row changed (check with
    `sql()`).
  - Token for A1 with `exp` in the past → 401; token signed with another secret → 401.
  - Dashboard regression: a real session for owner A (`auth/v1/token?grant_type=password` with the fixture user)
    still sees A1 + A2 rows.
  - Every existing tool via `mcp-server` with key A1 still returns a result and never `MARKER-B` / `a2-only`
    (extends `isolation.test.mjs`'s loop; the A2 marker is the case ScopedDb alone used to carry).
  - `mcp_tool_calls` rows for these calls exist (audit still written by the service role).
- [ ] 7.2 Revoke the A1 key in the DB mid-test (`update api_keys set is_active=false`) → next call refused within
  the same test (mint-time re-check).
- [ ] 7.3 Green locally (`npm run test:mcp-e2e` against the stack) and in CI. Commit.

## Task 8: SECURITY DEFINER rule

**Files:** `supabase/functions/_shared/mcp/rpcs.ts` (empty list), `supabase/tests/database/mcp_rpc_claim.test.sql`,
`docs/runbooks/mcp-server.md` (or the existing MCP runbook).

- [ ] 8.1 Today MCP tools call no RPCs (checked 2026-12-08). Add `MCP_RPCS = [] as const` and the pgTAP file with
  one meta-test: every function named in `MCP_RPCS` is SECURITY INVOKER, or its body contains `mcp_claim_site()`.
- [ ] 8.2 Runbook rule: a SECURITY DEFINER function reachable from MCP must check
  `mcp_claim_site() IS NULL OR <site> = mcp_claim_site()` itself, because RLS does not run inside it. Plan 5's
  dashboard-RPC tools start here.
- [ ] 8.3 Commit.

## Task 9: public-api (D3, recommended in scope)

`public-api/index.ts:293` uses a service-role client for `sites`, `tracking_sessions`, `page_views`,
`ai_agent_sessions`, `conversion_events`, `heatmap_data`, with the same `api_keys`. A key leaked from MCP reads the
same data there, so isolation in one and not the other does not change the external-launch risk.

**Files:** `supabase/functions/public-api/index.ts`, `tests/foundation/public-api-minted.test.mjs`,
`tests/mcp-e2e/public-api-isolation.test.mjs`, migration `20261231100002` (add `conversion_events`).

- [ ] 9.1 Tests first: static (no service client passed to the read handlers), E2E (A1 key → only A1 rows from every
  endpoint, writes refused).
- [ ] 9.2 Reuse `mintClient` for reads; keep the service role for key validation and `log_api_usage`.
- [ ] 9.3 Green. Commit.

If D3 = out: drop this task, keep `conversion_events` out of the migration, and record in the gap analysis that
public-api keys must not go to external sites until it is done.

## Task 10: Deploy runbook (owner runs; no deploy in this plan's PR)

- [ ] 10.1 Write the order into the PR description:
  1. Set the secret (`supabase secrets set MCP_JWT_SECRET=…`, or the ES256 pair). Never in the repo or the PR.
  2. `supabase db push --remote` (3–4 migrations). Dashboard check: Overview, Analytics and AI tabs load for an own
     site (no-claim path).
  3. Deploy `mcp-server` (and `public-api` if D3).
  4. One call per tool with an own key; check `mcp_tool_calls` outcomes are `ok`.
  5. Rollback: redeploy the previous `mcp-server` (service-role reads). The policies are inert for tokens without the
     claim, so they can stay.
- [ ] 10.2 Runbook notes: rotating or revoking the legacy JWT secret breaks MCP reads until `MCP_JWT_SECRET` is
  updated (path 1); the minted token is 60 s and per call, so revoking a key takes effect on the next call.
- [ ] 10.3 Update the gap analysis P0 row and `TODO.md` item "P0: DB-enforced tenant isolation" when merged.

---

## BLOCKS-LAUNCH tests (all four must be green before any external allowlist id)

| # | Test | Task |
|---|---|---|
| 1 | E2E cross-site through the real stack, no site filter on the request, A2 marker never leaks | 7 |
| 2 | pgTAP: claim isolation on every §3 table, non-vacuous counts | 2 |
| 3 | pgTAP: minted token is read-only; dashboard reads and writes unchanged | 2, 3 |
| 4 | Static: no service role in tools/ScopedDb, `scopedDb` gets the minted client, every `readAll` passes a max | 6 |

## Owner decisions

**Decided 2026-12-08 by the owner: all four recommendations accepted** (D1 path 1 now, path 2 before Plan 4;
D2 yes; D3 yes; D4 join through `page_views`).

- **D1 signing key:** path 1 (legacy HS256 secret as `MCP_JWT_SECRET`, now) or path 2 (signing-keys migration +
  imported ES256 key, after a staging proof). Recommendation: path 1 now, path 2 before broad opening (Plan 4).
- **D2 secret storage:** store the HS256 secret as an Edge secret next to the service role key (same blast radius).
  Recommendation: yes.
- **D3 public-api in scope:** recommendation: yes (Task 9), same keys and same risk.
- **D4 `user_interactions`:** policy join through `page_views` (no schema change; the table is empty/dead per
  earlier notes) or add `site_id`. Recommendation: join now; revisit if the table gets a writer.
