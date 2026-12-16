# MCP Plan 3: Advanced Analytics & SQL, Implementation Plan

> **Amended 2026-12-08 — subordinated (P3)** (`docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md`):
> - The analytics layer and rollups in the **main** database (Task 7, and curated tools on rollups, Task 15) move to
>   Plan 5 and are done first, reusing existing dashboard RPCs; they do not wait for database B.
> - Database B, per-site roles and `cortiq_execute_query` (all other tasks) start only after (1) a verified customer
>   need for ad-hoc SQL that curated tools cannot answer, recorded here, and (2) a separate security approval of
>   database B. Until then `sql:execute` stays hidden and unmapped.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to carry out this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** `docs/superpowers/specs/2026-12-06-mcp-architecture-design.md`, §4 (decision B), §5.1–5.4 (Plan 1 interfaces), §7.1–7.6, §8–§12.

**Goal:** Give MCP clients an `cortiq_execute_query` tool that runs read-only SQL against a documented `analytics` schema in a
**separate analytics database (B)**. In B, isolation is enforced by per-site PostgreSQL login roles and `FORCE ROW LEVEL SECURITY`
keyed on `session_user`. SQL validation is a second layer, and no external customer is enabled until the isolation, grants and
bypass suites pass.

**Architecture:**

```
database A (Supabase, shared with other apps)        database B (analytics only, decided in Task 1)
  raw tables ── analytics.refresh_rollups (hourly)      analytics.*  (FORCE RLS, site_id = current_site_id())
  analytics.* rollups + metrics + deletion_log           analytics_private.role_sites (session_user → site)
  public.analytics_export_* (service_role only)          roles: analytics_owner / _loader / _admin / s_<hex> per site
          │                                                         ▲
          └──► edge fn analytics-sync (hourly, cron secret) ──loader─┘
                                                                     ▲ site role, READ ONLY, 5 s, 1000 rows / 1 MB
  mcp-server ── cortiq_execute_query ── sql-guard (pg_query AST) ────┘  watchdog: pg_cancel_backend via analytics_admin
```

**Tech stack:**
- PostgreSQL 17 for B; the provider is decided in Task 1.
- `postgres` (porsager) **3.4.7** as the direct Postgres client.
- `libpg-query` **17.7.4** (the PG17 parser) for SQL validation.
- Deno edge functions.
- Node 22 `node:test`. Tests for A use PGlite, as in `tests/foundation`. Tests for B run against a real Postgres.

---

## Global Constraints

- **No customer names** anywhere: code, fixtures, docs, commit messages. Test data is synthetic: companies `co-a`, `co-b`;
  sites `site-a1`, `site-a2`, `site-b1`, with fixed UUIDs.
- **No security tests against production.** Every suite in `tests/analytics-db/` runs against a throwaway database. Each
  test-database helper refuses to run if the database name does not start with `cortiq_test_`.
- **A is shared with other apps.** Before every push, run `supabase db push --remote --dry-run` and read the output.
  Only after that, run `supabase db push --remote --yes`. Never edit an applied migration.
- **The SQL path never uses service_role, BYPASSRLS, a superuser or the loader/admin roles to execute customer SQL.**
  Customer SQL runs only as that site's own `s_<hex>` role.
- **Expandtalk's own sites only** until Task 18's gate is closed. `sql:execute` cannot be granted from the UI before then.
- Pinned dependencies are imported in one place each (`_shared/analytics-db/deps.ts`) and checked against `package-lock.json`.
  This follows the same pattern as `_shared/supabase.ts` and `tests/foundation/supabase-js-pin.test.mjs`.
- No `.env`, passwords, connection strings or role secrets in the repo. Secrets live in `supabase secrets` and CI secrets.
- **Write LF line endings.** On Windows, check with `git diff --stat` that only intended files changed.
- **Do not deploy** functions or FTP dist as part of a task unless the task says so. Deploy steps name the exact function.

## Review Focus (for whoever reviews each PR)

1. **Trust anchor.** Site identity must come only from `session_user` → `analytics_private.role_sites`. Nothing in the SQL path
   may read a GUC (`current_setting`), a header or a client-supplied value to decide the site.
2. **Effective privileges.** The grants test (Task 4) uses `has_*_privilege()`, which includes PUBLIC and role membership.
   Any new object in B must leave that test green without widening the allowlist.
3. **FORCE RLS on every table** in `analytics`. Every view is `security_invoker = true`. No SECURITY DEFINER function is
   executable by site roles except `analytics.current_site_id()`.
4. **The guard is not the barrier.** Task 13 runs every bypass attempt **without** the guard first. If one of them succeeds,
   the DB layer is wrong; fixing the guard does not fix it.
5. **Pseudonymisation in sync.** No raw session IDs, IPs, user agents, emails, gclids, form data, titles or query strings may
   reach B.

---

## File map

| Path | Kind | Task |
|---|---|---|
| `docs/analytics-db/provider-decision.md` | doc | 1 |
| `analytics-db/migrations/0001_baseline.sql` … `0004_*.sql` | B migrations (own sequence) | 3, 5 |
| `scripts/analytics-db/migrate.mjs` | B migration runner | 3 |
| `tests/analytics-db/_db.mjs` | throwaway-DB helper | 2 |
| `tests/analytics-db/*.test.mjs` | B suites (grants, isolation, bypass, executor) | 2, 4, 5, 6, 10, 12, 13 |
| `.github/workflows/analytics-db-tests.yml` | CI with a Postgres 17 service | 2 |
| `supabase/migrations/20261228000001_analytics_layer.sql` | A: schema, metrics, rollups, refresh cron | 7 |
| `supabase/migrations/20261228000002_analytics_export.sql` | A: pilot list, deletion log, export RPCs, sync cron | 8 |
| `supabase/migrations/20261228000003_mcp_rollup_rpcs.sql` | A: curated-tool RPCs on rollups | 15 |
| `supabase/migrations/20261228000004_mcp_sql_audit.sql` | A: `sql_hash`/`normalized_sql` audit columns + SQL outcomes | 14 |
| `tests/foundation/analytics-layer.{sql,test.mjs}` | PGlite tests for A | 7, 8, 15 |
| `supabase/functions/_shared/analytics-db/deps.ts` | the only import of `postgres` and `libpg-query` | 9 |
| `supabase/functions/_shared/analytics-db/pseudonymise.js` | HMAC keys, path/UTM cleaning | 9 |
| `supabase/functions/_shared/analytics-db/scram.js` | SCRAM-SHA-256 verifier | 6 |
| `supabase/functions/_shared/analytics-db/roles.ts` | role naming, ensure/drop | 6 |
| `supabase/functions/_shared/analytics-db/execute.ts` | site-role executor with limits and watchdog | 12 |
| `supabase/functions/_shared/sql-guard.js` | pg_query AST validation and normalisation | 11 |
| `supabase/functions/analytics-sync/index.ts` | hourly A → B sync | 9 |
| `supabase/functions/_shared/mcp/tools/sql.ts` + `services.ts` | `cortiq_execute_query` handler; `ctx.services.analytics` (guard + executor) | 14 |
| `supabase/functions/_shared/mcp/scoped-db.ts` | `ScopedDb.call` for `mcp_*` rollup RPCs | 15 |
| `docs/analytics-db/reuse-investigation.md` | §7.6 | 16 |
| `docs/runbooks/analytics-db.md` | operations: rotate secrets, add site, gate | 17, 18 |

---

### Task 0: Pre-flight, confirm Plan 1 and record its real names

**Files:** none (notes go into the PR description of Task 1).

- [ ] **Step 1:** Run `git log --oneline main -- supabase/functions/_shared/mcp/` and confirm that Plan 1 (foundation) is merged.
  If it is not, stop. Tasks 7–10 and 16 can start without Plan 1; Tasks 14–15 cannot.
- [ ] **Step 2:** Confirm Plan 1's tool contract (Plan 1 Task 9 "Contract for Plans 2 and 3", Task 10 pipeline) is what
  is merged. Tasks 14–15 are written against exactly these names:
  - `CATALOG` in `_shared/mcp/catalog.ts`; handlers as `export const cortiq_x: ToolHandler` in `_shared/mcp/tools/*.ts`,
    spread into `HANDLERS` in `registry.ts`;
  - `ToolContext = { db, siteId, now, principal: { keyId, permissions }, services, annotate }`;
  - `ToolServices` and `AuditDetail` in `types.ts`, `ToolError` in `errors.ts`, `deps.services(siteId)` in `callTool`;
  - `'sql:execute'` in `Permission` and in the `mcp_tool_calls.permission` CHECK;
  - the Plan 1 static test in `tests/foundation/mcp-tool-isolation.test.mjs` (allowed imports, tables per handler).
  If a name differs on main, stop and fix the plan, not the code: the contract is the review surface.
- [ ] **Step 3:** Check whether Plan 2 Task 10 is merged (`grep -n ga4_api_error supabase/functions/_shared/mcp/types.ts`).
  `20261228000004` always lists the GA4 outcomes in the outcome CHECK; if Plan 2 merges later, its
  `20261226000002` must be renumbered after `20261228000004` and list the SQL outcomes too.
- [ ] **Step 4:** Confirm the local test stack from Plan 1 (`supabase start`, pgTAP) exists. This plan does **not** rely on it
  for B (see Task 2), only for the E2E step in Task 14.

---

### Task 1: Decide the provider for B and provision it (decision task)

**Files:** Create `docs/analytics-db/provider-decision.md`.

The spec leaves the provider open (§12). Do not guess: score candidates against the criteria and record the result.
Candidates:
- (a) a second Supabase project in the same EU region as A;
- (b) another managed Postgres in the EU (for example Neon, Crunchy Bridge or Aiven);
- (c) self-hosted Postgres 17 on the planned EU browser host.

- [ ] **Step 1: Write the criteria table.** Each row is a hard requirement (H) or a weighted preference (P).

| # | Criterion | H/P | How to check |
|---|---|---|---|
| 1 | EU region; no new sub-processor, or one the DPA can add before the gate | H | provider DPA, region list |
| 2 | Postgres **17** (the parser tag `libpg-query@17.7.4` must match the server major) | H | `select version()` |
| 3 | The admin user can `REVOKE … FROM PUBLIC` on schema `public`, the database and its own functions | H | run Task 3 baseline on a trial |
| 4 | The admin user can `CREATE ROLE … LOGIN` and grant `pg_signal_backend` to `analytics_admin` | H | trial |
| 5 | Site roles can be created **without** inheriting provider roles (no forced membership in a provider group) | H | `pg_auth_members` after `CREATE ROLE` |
| 6 | `ALTER ROLE … SET statement_timeout` / `idle_in_transaction_session_timeout` / `work_mem` work; note whether `temp_file_limit` (superuser-only) is possible | H / P | trial |
| 7 | Reachable from Supabase Edge Functions over TLS: a direct connection, or a **session-mode** pooler. Transaction mode is rejected because `SET LOCAL`/cursors and per-role auth must hold for the whole transaction. Note the username format (Supavisor needs `role.<project_ref>`) | H | `deno run` probe from an edge function on a trial |
| 8 | Can run with **none** of `pg_cron`, `pg_net`, `http`, `dblink`, `postgres_fdw`, `plpython3u`, `file_fdw`, `adminpack`, `lo` installed (or they can be dropped) | H | `select extname from pg_extension` |
| 9 | Statement logging does not write `ALTER ROLE … PASSWORD` in clear (we send SCRAM verifiers, Task 6, so this is defence in depth) | P | provider log settings |
| 10 | Cost ≤ an agreed ceiling (write the number in the doc) at 10 GB / low CPU | P | price list |
| 11 | Point-in-time restore and encrypted at rest | P | provider docs |

- [ ] **Step 2: Run a trial for the top candidate.** Run Task 3's `0001_baseline.sql` and Task 4's grants test against it
  (they are provider-neutral). Record which criteria pass. If criterion 3, 4, 5 or 8 fails, the candidate is out.
- [ ] **Step 3: Record the decision** in `docs/analytics-db/provider-decision.md`. Include:
  - provider and region;
  - PG version;
  - connection mode and username format;
  - whether `temp_file_limit` is settable;
  - monthly cost;
  - the DPA/sub-processor change it needs;
  - who signed off.
- [ ] **Step 4: Provision and store secrets.** Do not paste the values in the PR.

```bash
supabase secrets set \
  ANALYTICS_DB_HOST=… ANALYTICS_DB_PORT=5432 ANALYTICS_DB_NAME=… \
  ANALYTICS_DB_USER_SUFFIX=""            # e.g. ".<project_ref>" for Supavisor session mode, else empty
  ANALYTICS_DB_LOADER_URL=postgres://analytics_loader:…@…/…?sslmode=require \
  ANALYTICS_DB_ADMIN_URL=postgres://analytics_admin:…@…/…?sslmode=require \
  ANALYTICS_ROLE_SECRET=$(openssl rand -hex 32) \
  ANALYTICS_PSEUDO_SECRET=$(openssl rand -hex 32)
```

  `ANALYTICS_DB_MIGRATE_URL` (the provider's admin user) is **not** an edge secret. It lives only on Daniel's machine and as a
  protected CI environment secret for the migrate job.
- [ ] **Step 5: Commit the decision doc.**

```bash
git add docs/analytics-db/provider-decision.md
git commit -m "docs(analytics-db): provider decision for database B"
```

---

### Task 2: Test harness for B (real Postgres, throwaway databases)

**Deviation from spec §9:** B is tested with `node:test` against a real Postgres 17. pgTAP is not used, because B is not a
Supabase project, and the suites need several concurrent logins (site role plus admin) that pgTAP cannot express.

**Files:**
- Create `tests/analytics-db/_db.mjs`
- Create `tests/analytics-db/harness.test.mjs`
- Create `.github/workflows/analytics-db-tests.yml`
- Modify `package.json` (script and devDependencies)

- [ ] **Step 1: Add the dependencies.**

```bash
npm install --save-dev --save-exact postgres@3.4.7 libpg-query@17.7.4
```

  Add the script `"test:analytics-db": "node --test --test-concurrency=1 tests/analytics-db/*.test.mjs"`.

- [ ] **Step 2: Write the helper.** Every test file gets a fresh database. Roles are cluster-global, so every role the test
  creates is dropped in `close()`.

```js
// tests/analytics-db/_db.mjs
// Throwaway database for the analytics-db suites. Never points at a real database:
// ANALYTICS_DB_TEST_URL must be a superuser on a disposable server (CI service container or local docker).
import postgres from 'postgres';
import { randomBytes } from 'node:crypto';
import { migrate } from '../../scripts/analytics-db/migrate.mjs';

export const TEST_URL = process.env.ANALYTICS_DB_TEST_URL;
export const skip = TEST_URL ? false : 'ANALYTICS_DB_TEST_URL not set';

export const SITES = {
  a1: '00000000-0000-4000-8000-0000000000a1',
  a2: '00000000-0000-4000-8000-0000000000a2',
  b1: '00000000-0000-4000-8000-0000000000b1',
};

export async function freshDb() {
  const name = `cortiq_test_${randomBytes(6).toString('hex')}`;
  const root = postgres(TEST_URL, { max: 1, onnotice: () => {} });
  await root.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(TEST_URL); url.pathname = `/${name}`;
  const created = [];
  const passwords = { loader: randomBytes(16).toString('hex'), admin: randomBytes(16).toString('hex') };
  await migrate({ url: url.toString(), dir: new URL('../../analytics-db/migrations/', import.meta.url), log: () => {} });
  const su = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await su.unsafe(`ALTER ROLE analytics_loader PASSWORD '${passwords.loader}'`);
  await su.unsafe(`ALTER ROLE analytics_admin PASSWORD '${passwords.admin}'`);
  const as = (user, password) => {
    const u = new URL(url); u.username = user; u.password = password;
    return postgres(u.toString(), { max: 1, onnotice: () => {}, prepare: false });
  };
  return {
    name, url: url.toString(), su, as,
    loader: () => as('analytics_loader', passwords.loader),
    admin: () => as('analytics_admin', passwords.admin),
    track: (role) => created.push(role),
    async close() {
      await su.end();
      await root.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      for (const r of created) await root.unsafe(`DROP ROLE IF EXISTS ${r}`);
      await root.end();
    },
  };
}

if (TEST_URL && !/^cortiq_test_|^postgres$/.test(new URL(TEST_URL).pathname.slice(1))) {
  throw new Error('ANALYTICS_DB_TEST_URL must point at a disposable server (database postgres or cortiq_test_*)');
}
```

- [ ] **Step 3: Write the failing harness test.**

```js
// tests/analytics-db/harness.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, skip } from './_db.mjs';

test('a fresh database has the analytics schema and the three service roles', { skip }, async () => {
  const db = await freshDb();
  try {
    const roles = await db.su`select rolname from pg_roles where rolname like 'analytics\\_%' order by 1`;
    assert.deepEqual(roles.map((r) => r.rolname), ['analytics_admin', 'analytics_loader', 'analytics_owner']);
    const [{ n }] = await db.su`select count(*)::int n from pg_namespace where nspname in ('analytics','analytics_private','analytics_meta')`;
    assert.equal(n, 3);
  } finally { await db.close(); }
});
```

- [ ] **Step 4:** Run `docker run --rm -d -p 55432:5432 -e POSTGRES_PASSWORD=pw --name cortiq-adb postgres:17`, then
  `ANALYTICS_DB_TEST_URL=postgres://postgres:pw@localhost:55432/postgres npm run test:analytics-db`.
  Expected: FAIL (cannot find `scripts/analytics-db/migrate.mjs`). Make it pass in Task 3.
- [ ] **Step 5: Add CI.** If Task 1 chose Supabase for B, use `supabase/postgres:17.x` as the image so the reserved roles match.

```yaml
# .github/workflows/analytics-db-tests.yml
name: analytics-db tests
on:
  pull_request:
    paths: ['analytics-db/**', 'scripts/analytics-db/**', 'tests/analytics-db/**',
            'supabase/functions/_shared/analytics-db/**', 'supabase/functions/_shared/sql-guard.js',
            'package.json', 'package-lock.json']
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      pg:
        image: postgres:17
        env: { POSTGRES_PASSWORD: pw }
        ports: ['5432:5432']
        options: --health-cmd "pg_isready -U postgres" --health-interval 2s --health-retries 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run test:analytics-db
        env: { ANALYTICS_DB_TEST_URL: postgres://postgres:pw@localhost:5432/postgres }
```

- [ ] **Step 6:** Commit together with Task 3 (the harness test only passes once the runner exists).

---

### Task 3: B migrations folder, runner and baseline hardening

**Files:**
- Create `analytics-db/migrations/0001_baseline.sql`
- Create `scripts/analytics-db/migrate.mjs`
- Create `analytics-db/README.md` (5 lines: what B is, how to migrate, never edit an applied file)

B has its **own** sequence (`0001_…`), separate from `supabase/migrations/`. The Supabase CLI never sees it.

- [ ] **Step 1: Write the runner.**

```js
// scripts/analytics-db/migrate.mjs
// Applies analytics-db/migrations/*.sql in order, each in its own transaction, and records them.
// Usage: ANALYTICS_DB_MIGRATE_URL=… node scripts/analytics-db/migrate.mjs [--dry-run]
import postgres from 'postgres';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function migrate({ url, dir, dryRun = false, log = console.log }) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`create schema if not exists analytics_meta`;
    await sql`create table if not exists analytics_meta.schema_migrations (
      version text primary key, sha256 text not null, applied_at timestamptz not null default now())`;
    const done = new Map((await sql`select version, sha256 from analytics_meta.schema_migrations`).map((r) => [r.version, r.sha256]));
    const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
    for (const f of files) {
      const body = readFileSync(new URL(f, dir), 'utf8');
      const hash = createHash('sha256').update(body).digest('hex');
      if (done.has(f)) {
        if (done.get(f) !== hash) throw new Error(`${f} changed after it was applied`);
        continue;
      }
      log(`${dryRun ? 'would apply' : 'apply'} ${f}`);
      if (dryRun) continue;
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`insert into analytics_meta.schema_migrations (version, sha256) values (${f}, ${hash})`;
      });
    }
  } finally { await sql.end(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.ANALYTICS_DB_MIGRATE_URL;
  if (!url) { console.error('ANALYTICS_DB_MIGRATE_URL is not set'); process.exit(1); }
  await migrate({ url, dir: pathToFileURL('analytics-db/migrations/'), dryRun: process.argv.includes('--dry-run') });
}
```

- [ ] **Step 2: Write the baseline.** Roles and hardening come first; tables come in Task 5.

```sql
-- analytics-db/migrations/0001_baseline.sql
-- Database B: roles, schemas and PUBLIC hardening. Site isolation is anchored in session_user (see 0002).

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_owner') THEN
    CREATE ROLE analytics_owner NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_loader') THEN
    CREATE ROLE analytics_loader LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_admin') THEN
    CREATE ROLE analytics_admin LOGIN NOINHERIT CREATEROLE;
  END IF;
END $$;

-- The migrating user acts as the owner; nobody else is a member of analytics_owner.
GRANT analytics_owner TO CURRENT_USER;
GRANT pg_signal_backend TO analytics_admin;
ALTER ROLE analytics_loader SET statement_timeout = '120s';
ALTER ROLE analytics_admin  SET statement_timeout = '30s';

-- PUBLIC applies to every role, including the per-site roles. Take it away first.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO analytics_loader', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO analytics_admin WITH GRANT OPTION', current_database());
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    REVOKE ALL ON SCHEMA extensions FROM PUBLIC;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS analytics AUTHORIZATION analytics_owner;
CREATE SCHEMA IF NOT EXISTS analytics_private AUTHORIZATION analytics_owner;
ALTER SCHEMA analytics_meta OWNER TO analytics_owner;
REVOKE ALL ON SCHEMA analytics, analytics_private, analytics_meta FROM PUBLIC;
GRANT USAGE ON SCHEMA analytics, analytics_private TO analytics_loader, analytics_admin;

-- Objects created later by the owner never reach PUBLIC by default.
ALTER DEFAULT PRIVILEGES FOR ROLE analytics_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE analytics_owner REVOKE USAGE ON TYPES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE analytics_owner REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE analytics_owner REVOKE ALL ON SEQUENCES FROM PUBLIC;

-- Dangerous extensions are not allowed in B (Task 4 asserts the allowlist).
DROP EXTENSION IF EXISTS dblink, postgres_fdw, file_fdw, http, pg_net, pg_cron, adminpack, lo;
```

- [ ] **Step 3:** Run `npm run test:analytics-db`. Expected: harness test FAIL (`analytics_private` exists but
  `analytics_meta` count is right; it fails only if the runner is wrong). Fix until PASS.
- [ ] **Step 4:** Run `node --test tests/analytics-db/harness.test.mjs` twice against the same server. Roles are
  `IF NOT EXISTS`, so the second run must also PASS.
- [ ] **Step 5: Commit.**

```bash
git add analytics-db scripts/analytics-db tests/analytics-db .github/workflows/analytics-db-tests.yml package.json package-lock.json
git commit -m "feat(analytics-db): database B baseline, runner and test harness"
```

---

### Task 4: Grants inventory test (allowlist of effective privileges)

**Files:** Create `tests/analytics-db/grants.test.mjs`.

The test uses `has_*_privilege()`, which answers for **effective** rights (PUBLIC + memberships), and walks
`pg_auth_members` recursively. It runs once for an unprivileged probe role made the same way as a site role. After Task 6,
it also runs for a real site role.

- [ ] **Step 1: Write the failing test.**

```js
// tests/analytics-db/grants.test.mjs
// Effective privileges of a site role, as an allowlist. Anything not listed here is a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, skip } from './_db.mjs';

const ALLOWED_SCHEMAS = ['analytics', 'information_schema', 'pg_catalog'];
const ALLOWED_EXTENSIONS = ['plpgsql', 'pgcrypto', 'pg_stat_statements', 'pg_graphql', 'supabase_vault', 'uuid-ossp'];
const DANGEROUS = [
  'pg_read_file(text)', 'pg_read_binary_file(text)', 'pg_ls_dir(text)', 'pg_stat_file(text)',
  'lo_import(text)', 'lo_export(oid,text)', 'pg_reload_conf()', 'pg_rotate_logfile()',
  'pg_terminate_backend(integer,bigint)', 'pg_cancel_backend(integer)', 'dblink_connect(text)',
  'pg_promote(boolean,integer)', 'pg_logical_emit_message(boolean,text,text)',
];

export async function inventory(su, role) {
  const q = (s) => su.unsafe(s, [role]);
  return {
    attrs: (await q(`select rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
                     from pg_roles where rolname = $1`))[0],
    memberOf: (await q(`with recursive m(oid) as (
                          select roleid from pg_auth_members where member = (select oid from pg_roles where rolname = $1)
                          union select a.roleid from pg_auth_members a join m on a.member = m.oid)
                        select r.rolname from m join pg_roles r on r.oid = m.oid`)).map((r) => r.rolname),
    schemas: (await q(`select nspname from pg_namespace where has_schema_privilege($1, oid, 'USAGE') order by 1`))
      .map((r) => r.nspname).filter((n) => !n.startsWith('pg_toast') && !n.startsWith('pg_temp')),
    createSchemas: (await q(`select nspname from pg_namespace where has_schema_privilege($1, oid, 'CREATE')`)).map((r) => r.nspname),
    db: (await q(`select has_database_privilege($1, current_database(), 'CONNECT') c,
                         has_database_privilege($1, current_database(), 'TEMP') t,
                         has_database_privilege($1, current_database(), 'CREATE') cr`))[0],
    tables: await q(`select n.nspname, c.relname, p.priv
                     from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
                     where c.relkind in ('r','v','m','p','f','S')
                       and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
                       and has_table_privilege($1, c.oid, p.priv)`),
    functions: (await q(`select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f, p.prosecdef
                         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                         where n.nspname not in ('pg_catalog','information_schema')
                           and has_function_privilege($1, p.oid, 'EXECUTE')`)),
    dangerous: (await su.unsafe(`select f from unnest($2::text[]) f
                                 where to_regprocedure(f) is not null and has_function_privilege($1, to_regprocedure(f), 'EXECUTE')`,
                                [role, DANGEROUS])).map((r) => r.f),
    publicDefaults: await su`select defaclrole::regrole::text owner, defaclobjtype, defaclacl::text acl from pg_default_acl
                             where exists (select 1 from aclexplode(defaclacl) a where a.grantee = 0)`,
    extensions: (await su`select extname from pg_extension`).map((r) => r.extname),
  };
}

export function assertSiteRoleInventory(inv) {
  assert.deepEqual(inv.attrs, { rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false,
                                rolreplication: false, rolbypassrls: false });
  assert.deepEqual(inv.memberOf, [], 'site roles are members of nothing');
  assert.deepEqual(inv.schemas, ALLOWED_SCHEMAS);
  assert.deepEqual(inv.createSchemas, []);
  assert.deepEqual(inv.db, { c: true, t: false, cr: false });
  for (const t of inv.tables) {
    assert.equal(t.nspname, 'analytics', `${t.nspname}.${t.relname}`);
    assert.equal(t.priv, 'SELECT', `${t.relname} ${t.priv}`);
  }
  assert.deepEqual(inv.functions.map((f) => f.f), ['analytics.current_site_id()']);
  assert.deepEqual(inv.dangerous, []);
  assert.deepEqual(inv.publicDefaults, [], 'no default privilege grants anything to PUBLIC');
  for (const e of inv.extensions) assert.ok(ALLOWED_EXTENSIONS.includes(e), `extension ${e} is not allowed in B`);
}

test('a role made like a site role has only the allowed effective privileges', { skip }, async () => {
  const db = await freshDb();
  try {
    await db.su.unsafe(`CREATE ROLE s_probe00000000000 LOGIN NOINHERIT`); db.track('s_probe00000000000');
    await db.su`select analytics_private.grant_site_role('s_probe00000000000')`;
    assertSiteRoleInventory(await inventory(db.su, 's_probe00000000000'));
  } finally { await db.close(); }
});

test('the loader cannot bypass RLS and is not a superuser', { skip }, async () => {
  const db = await freshDb();
  try {
    const inv = await inventory(db.su, 'analytics_loader');
    assert.equal(inv.attrs.rolbypassrls, false);
    assert.equal(inv.attrs.rolsuper, false);
    assert.deepEqual(inv.memberOf, []);
  } finally { await db.close(); }
});
```

- [ ] **Step 2:** Run `npm run test:analytics-db`. Expected: FAIL (`analytics_private.grant_site_role` does not exist).
  It passes after Task 5.
- [ ] **Step 3: Note for the provider trial.** On a managed provider, `pg_default_acl` may hold PUBLIC grants for provider
  roles (for example `supabase_admin`). Do **not** widen the test. Revoke them in `0001_baseline.sql` if the migrate user is
  allowed to; if not, write the exact rows in `provider-decision.md` and assert they do not reach schema `analytics`.
- [ ] **Step 4:** Commit with Task 5.

---

### Task 5: Tables, RLS on `session_user`, views and per-role grants in B

**Files:** Create `analytics-db/migrations/0002_tables_rls.sql` and `tests/analytics-db/rls.test.mjs`.

**Deviation from spec §7.3:**
- The spec's policy reads `role_sites` directly, which would require every site role to read the whole mapping.
- Here, `role_sites` lives in `analytics_private`, which site roles cannot see. The policy calls
  `analytics.current_site_id()`, a SECURITY DEFINER, `STABLE` function with `search_path = ''`.
- `session_user` cannot be changed by `SET ROLE`, `set_config` or `RESET`. Only a superuser can run
  `SET SESSION AUTHORIZATION`.

- [ ] **Step 1: Write the failing RLS test.**

```js
// tests/analytics-db/rls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, skip, SITES } from './_db.mjs';

async function seed(db) {
  const ld = db.loader();
  for (const [k, id] of Object.entries(SITES)) {
    await ld`insert into analytics.site_daily (site_id, day, visits, visitors, page_views, bounces, engaged_visits, conversions,
             ai_training, ai_agentic, ai_citation, ai_other) values (${id}, '2026-12-01', ${k.length}, 1, 1, 0, 0, 0, 0, 0, 0, 0)`;
  }
  await ld.end();
}

test('the owner and the loader are also subject to FORCE RLS policies', { skip }, async () => {
  const db = await freshDb();
  try {
    const rows = await db.su`select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c
                             join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'analytics' and c.relkind = 'r'`;
    assert.ok(rows.length >= 9);
    for (const r of rows) assert.ok(r.relrowsecurity && r.relforcerowsecurity, `${r.relname} has FORCE RLS`);
    const views = await db.su`select c.relname, c.reloptions from pg_class c join pg_namespace n on n.oid = c.relnamespace
                              where n.nspname = 'analytics' and c.relkind = 'v'`;
    for (const v of views) assert.ok((v.reloptions ?? []).includes('security_invoker=true'), `${v.relname} is security_invoker`);
  } finally { await db.close(); }
});

test('a role that is not in role_sites sees no rows', { skip }, async () => {
  const db = await freshDb();
  try {
    await seed(db);
    await db.su.unsafe(`CREATE ROLE s_nomap00000000000 LOGIN NOINHERIT PASSWORD 'x1'`); db.track('s_nomap00000000000');
    await db.su.unsafe(`GRANT CONNECT ON DATABASE ${db.name} TO s_nomap00000000000`);
    await db.su`select analytics_private.grant_site_role('s_nomap00000000000')`;
    const c = db.as('s_nomap00000000000', 'x1');
    assert.deepEqual(await c`select * from analytics.site_daily`, []);
    await c.end();
  } finally { await db.close(); }
});

test('every analytics column has a comment (describe_schema reads them)', { skip }, async () => {
  const db = await freshDb();
  try {
    const missing = await db.su`select c.table_name, c.column_name from information_schema.columns c
      where c.table_schema = 'analytics'
        and col_description(format('analytics.%I', c.table_name)::regclass, c.ordinal_position) is null`;
    assert.deepEqual(missing, []);
  } finally { await db.close(); }
});
```

- [ ] **Step 2:** Run it. Expected: FAIL (`analytics.site_daily` does not exist).
- [ ] **Step 3: Write the migration.** Row tables hold pseudonymised rows (Task 9). The site rollups mirror A's rollups.

```sql
-- analytics-db/migrations/0002_tables_rls.sql
SET LOCAL ROLE analytics_owner;

-- Who is who. Site roles cannot read this schema.
CREATE TABLE analytics_private.role_sites (
  role_name  name PRIMARY KEY,
  site_id    uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE analytics_private.sync_state (
  site_id    uuid NOT NULL,
  source     text NOT NULL,
  watermark  timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, source)
);
GRANT SELECT, INSERT, DELETE ON analytics_private.role_sites TO analytics_admin;
GRANT SELECT ON analytics_private.role_sites TO analytics_loader;
GRANT SELECT, INSERT, UPDATE, DELETE ON analytics_private.sync_state TO analytics_loader;

-- The trust anchor: the login identity, which SET ROLE / set_config / RESET cannot change.
CREATE FUNCTION analytics.current_site_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT site_id FROM analytics_private.role_sites WHERE role_name = session_user
$$;
REVOKE ALL ON FUNCTION analytics.current_site_id() FROM PUBLIC;
COMMENT ON FUNCTION analytics.current_site_id() IS 'The site this login role may read. Derived from session_user only.';

CREATE TABLE analytics.metrics (
  name        text PRIMARY KEY,
  expression  text NOT NULL,
  unit        text NOT NULL,
  description text NOT NULL
);
COMMENT ON TABLE analytics.metrics IS 'Metric definitions. Same text as CortIQ''s dashboard uses.';
COMMENT ON COLUMN analytics.metrics.name IS 'Metric name, e.g. visits.';
COMMENT ON COLUMN analytics.metrics.expression IS 'SQL over analytics.site_daily that computes it.';
COMMENT ON COLUMN analytics.metrics.unit IS 'count, ratio, seconds.';
COMMENT ON COLUMN analytics.metrics.description IS 'Plain-language definition.';

CREATE TABLE analytics.sessions (
  site_id uuid NOT NULL, session_key text NOT NULL, started_at timestamptz NOT NULL, day date NOT NULL,
  duration_seconds integer, page_views integer NOT NULL, device_type text, browser text, os text, country_code text,
  source text NOT NULL, medium text, campaign text, landing_path text, is_bounce boolean NOT NULL,
  is_engaged boolean NOT NULL, converted boolean NOT NULL,
  PRIMARY KEY (site_id, session_key)
);
CREATE TABLE analytics.page_views (
  site_id uuid NOT NULL, row_key text NOT NULL, session_key text, viewed_at timestamptz NOT NULL, day date NOT NULL,
  path text NOT NULL, time_on_page integer, scroll_depth integer, is_exit boolean,
  PRIMARY KEY (site_id, row_key)
);
CREATE TABLE analytics.ai_bot_hits (
  site_id uuid NOT NULL, row_key text NOT NULL, detected_at timestamptz NOT NULL, day date NOT NULL, path text,
  bot_name text NOT NULL, request_type text NOT NULL, source text, js_executed boolean, probe_triggered boolean,
  PRIMARY KEY (site_id, row_key)
);
CREATE TABLE analytics.form_sessions (
  site_id uuid NOT NULL, row_key text NOT NULL, session_key text, form_key text, form_type text, started_at timestamptz,
  day date NOT NULL, completed boolean NOT NULL, abandoned boolean NOT NULL, completion_time integer,
  fields_completed integer, total_fields integer, error_count integer, device_type text,
  PRIMARY KEY (site_id, row_key)
);
CREATE TABLE analytics.conversions (
  site_id uuid NOT NULL, row_key text NOT NULL, session_key text, created_at timestamptz NOT NULL, day date NOT NULL,
  event_name text, event_type text, event_value numeric, lead_quality text,
  PRIMARY KEY (site_id, row_key)
);
CREATE TABLE analytics.site_daily (
  site_id uuid NOT NULL, day date NOT NULL, visits integer NOT NULL, visitors integer NOT NULL,
  page_views integer NOT NULL, bounces integer NOT NULL, engaged_visits integer NOT NULL, conversions integer NOT NULL,
  ai_training integer NOT NULL, ai_agentic integer NOT NULL, ai_citation integer NOT NULL, ai_other integer NOT NULL,
  PRIMARY KEY (site_id, day)
);
CREATE TABLE analytics.page_daily (
  site_id uuid NOT NULL, day date NOT NULL, path text NOT NULL, views integer NOT NULL, visits integer NOT NULL,
  PRIMARY KEY (site_id, day, path)
);
CREATE TABLE analytics.source_daily (
  site_id uuid NOT NULL, day date NOT NULL, source text NOT NULL, medium text NOT NULL, visits integer NOT NULL,
  bounces integer NOT NULL, conversions integer NOT NULL,
  PRIMARY KEY (site_id, day, source, medium)
);
CREATE TABLE analytics.bot_daily (
  site_id uuid NOT NULL, day date NOT NULL, bot_name text NOT NULL, request_type text NOT NULL, hits integer NOT NULL,
  js_executed integer NOT NULL, probe_triggered integer NOT NULL,
  PRIMARY KEY (site_id, day, bot_name, request_type)
);

-- Column comments: one line each, written for an analyst. (Full list in the PR; abbreviated pattern below.)
COMMENT ON TABLE analytics.sessions IS 'One row per visit. session_key is a per-site pseudonym, not the tracker id.';
COMMENT ON COLUMN analytics.sessions.site_id IS 'Site. Always your own site; other sites are not visible.';
COMMENT ON COLUMN analytics.sessions.session_key IS 'Pseudonymous visit key, stable within this database only.';
-- … every column of every table gets a COMMENT ON COLUMN (rls.test.mjs fails otherwise).

DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'analytics' AND c.relkind = 'r' LOOP
    EXECUTE format('ALTER TABLE analytics.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE analytics.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY loader_all ON analytics.%I FOR ALL TO analytics_loader USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON analytics.%I TO analytics_loader', t);
    IF t = 'metrics' THEN
      EXECUTE 'CREATE POLICY read_all ON analytics.metrics FOR SELECT USING (true)';
    ELSE
      EXECUTE format('CREATE POLICY own_site ON analytics.%I FOR SELECT USING (site_id = (SELECT analytics.current_site_id()))', t);
    END IF;
  END LOOP;
END $$;

CREATE VIEW analytics.site_daily_metrics WITH (security_invoker = true, security_barrier = true) AS
SELECT site_id, day, visits, visitors, page_views,
       CASE WHEN visits > 0 THEN round(bounces::numeric / visits, 4) END AS bounce_rate,
       CASE WHEN visits > 0 THEN round(engaged_visits::numeric / visits, 4) END AS engagement_rate,
       conversions, ai_training + ai_agentic + ai_citation + ai_other AS ai_hits
FROM analytics.site_daily;
COMMENT ON VIEW analytics.site_daily_metrics IS 'site_daily with rates computed as the dashboard does.';
-- (column comments on the view too)

-- Grants for one site role. Run by analytics_admin when a role is created, and by regrant_all() after migrations.
CREATE FUNCTION analytics_private.grant_site_role(p_role name) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_role !~ '^s_[0-9a-z]{16}$' THEN RAISE EXCEPTION 'not a site role: %', p_role; END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA analytics TO %I', p_role);
  EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO %I', p_role);
  EXECUTE format('GRANT EXECUTE ON FUNCTION analytics.current_site_id() TO %I', p_role);
END $$;
REVOKE ALL ON FUNCTION analytics_private.grant_site_role(name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics_private.grant_site_role(name) TO analytics_admin;

CREATE FUNCTION analytics_private.regrant_all() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r name; BEGIN
  FOR r IN SELECT role_name FROM analytics_private.role_sites LOOP
    PERFORM analytics_private.grant_site_role(r);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION analytics_private.regrant_all() FROM PUBLIC;
```

  Notes:
  - CONNECT on the database is granted by `analytics_admin`, which holds it WITH GRANT OPTION (Task 6), not by the owner.
  - **Every later B migration that adds a table ends with `SELECT analytics_private.regrant_all();`.** Add this sentence to
    `analytics-db/README.md`.
  - Then seed `analytics.metrics` with the same rows as A's `analytics.metrics` (Task 7, Step 3). The text is identical,
    and `tests/foundation/analytics-layer.test.mjs` compares both files.

- [ ] **Step 4:** Run `npm run test:analytics-db`. Expected: harness, grants and rls tests PASS.
- [ ] **Step 5: Commit.**

```bash
git add analytics-db/migrations/0002_tables_rls.sql tests/analytics-db/grants.test.mjs tests/analytics-db/rls.test.mjs analytics-db/README.md
git commit -m "feat(analytics-db): analytics tables with FORCE RLS on session_user"
```

---

### Task 6: Per-site login roles (random names, derived passwords, SCRAM verifiers)

**Files:**
- Create `supabase/functions/_shared/analytics-db/scram.js`
- Create `supabase/functions/_shared/analytics-db/roles.ts`
- Create `tests/foundation/analytics-scram.test.mjs`
- Create `tests/analytics-db/roles.test.mjs`

**Deviation from spec §7.3:**
- Role names are `s_<16 random [0-9a-z]>`, not `site_<uuid-short>`, because `pg_roles` is readable by every role and
  would list site ids.
- The password is derived, never stored: `base64url(HMAC-SHA256(ANALYTICS_ROLE_SECRET, 'cortiq-analytics-role-v1:' + role))`.
- It is set as a SCRAM-SHA-256 verifier computed in the function, so no log line ever holds the password.

- [ ] **Step 1: Write the failing unit test** (Node, no database). It checks the vector from RFC 7677 §3 by recomputing
  ServerKey/StoredKey with a fixed salt.

```js
// tests/foundation/analytics-scram.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scramVerifier, derivePassword } from '../../supabase/functions/_shared/analytics-db/scram.js';

test('SCRAM-SHA-256 verifier has the format PostgreSQL accepts', async () => {
  const v = await scramVerifier('pencil', Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'), 4096);
  assert.equal(v, 'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=');
});

test('role passwords are derived from the secret and the role name only', async () => {
  const a = await derivePassword('k'.repeat(64), 's_0123456789abcdef');
  assert.equal(a, await derivePassword('k'.repeat(64), 's_0123456789abcdef'));
  assert.notEqual(a, await derivePassword('k'.repeat(64), 's_0123456789abcdeg'));
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
});
```

  (The expected verifier string above is the RFC 7677 test vector's StoredKey/ServerKey for password `pencil`. If it
  differs, recompute it once with PostgreSQL itself, `SET password_encryption='scram-sha-256'` then `\password`, and paste
  that. Do not loosen the assertion.)

- [ ] **Step 2:** Run `npm run test:foundation -- --test-name-pattern=SCRAM`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.**

```js
// supabase/functions/_shared/analytics-db/scram.js
// SCRAM-SHA-256 verifier (RFC 5802/7677) so ALTER ROLE never carries a clear-text password.
// Plain JS on WebCrypto: runs in Deno and in Node 22.
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, typeof data === 'string' ? enc.encode(data) : data);
}

export async function scramVerifier(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = 4096) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salted = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256);
  const clientKey = await hmac(salted, 'Client Key');
  const storedKey = await crypto.subtle.digest('SHA-256', clientKey);
  const serverKey = await hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

export async function derivePassword(secretHex, role) {
  const key = new Uint8Array(secretHex.match(/../g).map((h) => parseInt(h, 16)));
  return b64url(await hmac(key, `cortiq-analytics-role-v1:${role}`));
}

export function newRoleName() {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return 's_' + Array.from(bytes, (b) => alphabet[b % 36]).join('');
}
```

```ts
// supabase/functions/_shared/analytics-db/roles.ts
// Ensures one login role per enabled site in database B. Runs as analytics_admin.
import { postgres } from './deps.ts';
import { derivePassword, newRoleName, scramVerifier } from './scram.js';

type Sql = ReturnType<typeof postgres>;

export async function ensureSiteRole(admin: Sql, siteId: string, secret: string): Promise<string> {
  const [found] = await admin`select role_name from analytics_private.role_sites where site_id = ${siteId}`;
  if (found) return found.role_name;
  const role = newRoleName();
  const verifier = await scramVerifier(await derivePassword(secret, role));
  await admin.begin(async (tx) => {
    await tx.unsafe(`CREATE ROLE ${role} LOGIN NOINHERIT CONNECTION LIMIT 3 PASSWORD '${verifier}'`);
    await tx.unsafe(`GRANT CONNECT ON DATABASE ${await currentDb(tx)} TO ${role}`);
    await tx.unsafe(`ALTER ROLE ${role} SET statement_timeout = '5s'`);
    await tx.unsafe(`ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '10s'`);
    await tx.unsafe(`ALTER ROLE ${role} SET work_mem = '16MB'`);
    await tx.unsafe(`ALTER ROLE ${role} SET default_transaction_read_only = on`);
    await tx`insert into analytics_private.role_sites (role_name, site_id) values (${role}, ${siteId})`;
    await tx`select analytics_private.grant_site_role(${role})`;
  });
  return role;
}

export async function dropSiteRole(admin: Sql, siteId: string): Promise<void> {
  const [found] = await admin`select role_name from analytics_private.role_sites where site_id = ${siteId}`;
  if (!found) return;
  const role = found.role_name as string;
  if (!/^s_[0-9a-z]{16}$/.test(role)) throw new Error('unexpected role name');
  await admin`select pg_terminate_backend(pid) from pg_stat_activity where usename = ${role}`;
  await admin.begin(async (tx) => {
    await tx`delete from analytics_private.role_sites where role_name = ${role}`;
    await tx.unsafe(`DROP OWNED BY ${role}`);
    await tx.unsafe(`DROP ROLE ${role}`);
  });
}

async function currentDb(tx: Sql): Promise<string> {
  const [{ d }] = await tx`select quote_ident(current_database()) d`;
  return d;
}
```

  `role` only ever comes from `newRoleName()` or `role_sites` and is checked against `^s_[0-9a-z]{16}$`. That is why
  `unsafe` with interpolation is acceptable here, and nowhere else.
  `pg_terminate_backend` works because `analytics_admin` is in `pg_signal_backend`.
  Add `temp_file_limit` to the `ALTER ROLE` list only if `provider-decision.md` says it is settable.

- [ ] **Step 4: Write the role test against B.** It uses the Node `postgres` package; `roles.ts` is tested through a
  Node-compatible twin (`deps` maps to the npm package). Put the logic used by both in `roles.ts` and import it with
  `--experimental-strip-types`, or keep `roles.ts` thin and test the SQL it runs, as below.

```js
// tests/analytics-db/roles.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, skip, SITES } from './_db.mjs';
import { scramVerifier, derivePassword, newRoleName } from '../../supabase/functions/_shared/analytics-db/scram.js';
import { inventory, assertSiteRoleInventory } from './grants.test.mjs';

const SECRET = 'ab'.repeat(32);

test('a site role logs in with its derived password and has the allowlisted privileges only', { skip }, async () => {
  const db = await freshDb();
  try {
    const role = newRoleName(); db.track(role);
    const admin = db.admin();
    const v = await scramVerifier(await derivePassword(SECRET, role));
    await admin.unsafe(`CREATE ROLE ${role} LOGIN NOINHERIT CONNECTION LIMIT 3 PASSWORD '${v}'`);
    await admin.unsafe(`GRANT CONNECT ON DATABASE ${db.name} TO ${role}`);
    await admin`insert into analytics_private.role_sites (role_name, site_id) values (${role}, ${SITES.a1})`;
    await admin`select analytics_private.grant_site_role(${role})`;
    await admin.end();
    const c = db.as(role, await derivePassword(SECRET, role));
    const [{ s }] = await c`select analytics.current_site_id() s`;
    assert.equal(s, SITES.a1);
    await c.end();
    assertSiteRoleInventory(await inventory(db.su, role));
  } finally { await db.close(); }
});

test('the role name does not contain the site id', () => {
  for (let i = 0; i < 100; i++) assert.match(newRoleName(), /^s_[0-9a-z]{16}$/);
});
```

- [ ] **Step 5:** Run `npm run test:foundation` and `npm run test:analytics-db`. Expected: PASS.
- [ ] **Step 6: Commit.**

```bash
git add supabase/functions/_shared/analytics-db/scram.js supabase/functions/_shared/analytics-db/roles.ts tests/foundation/analytics-scram.test.mjs tests/analytics-db/roles.test.mjs
git commit -m "feat(analytics-db): per-site login roles with derived SCRAM passwords"
```

---

### Task 7: Database A, analytics layer (metrics, rollups, hourly refresh)

**Files:**
- Create `supabase/migrations/20261228000001_analytics_layer.sql`
- Create `tests/foundation/analytics-layer.sql`
- Create `tests/foundation/analytics-layer.test.mjs`

The rollups use the same definitions as `get_overview_metrics` (`20261122000001_ai_visits_classified.sql`):
- **Internal URLs are excluded:** `wp-admin`, `wp-login`, `elementor-preview`, `elementor=`, `preview=true`.
- **Path:** `regexp_replace(url, '^https?://[^/]+', '')`.
- **Visits:** `tracking_sessions` by `started_at`.
- **Bounce:** `page_views <= 1`.
- **AI split:** by `ai_bot_traffic.request_type`.
- **Engaged visit:** `duration_seconds >= 10 OR page_views >= 2 OR converted`, the same definition as the aggregate
  engagement rule.

- [ ] **Step 1: Write the failing fixture.** Follow `tests/foundation/overview-metrics.sql`:
  - create the roles `anon`, `authenticated` and `service_role`;
  - stub `auth.uid()`;
  - create minimal `sites`, `tracking_sessions`, `page_views`, `ai_bot_traffic`, `conversion_events` and `form_sessions` tables;
  - `\ir ../../supabase/migrations/20261228000001_analytics_layer.sql`;
  - insert two sites with known rows;
  - call `analytics.refresh_rollups`;
  - check the results with `DO $$ … ASSERT … $$`.

```sql
-- tests/foundation/analytics-layer.sql (assertions part)
SELECT analytics.refresh_rollups('00000000-0000-4000-8000-0000000000a1', '2026-12-01', '2026-12-02');
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM analytics.site_daily WHERE site_id = '00000000-0000-4000-8000-0000000000a1' AND day = '2026-12-01';
  ASSERT r.visits = 3, 'three sessions started that day';
  ASSERT r.page_views = 4, 'wp-admin page view is excluded';
  ASSERT r.bounces = 2, 'sessions with page_views <= 1';
  ASSERT r.ai_training = 1 AND r.ai_agentic = 1 AND r.ai_other = 1, 'request_type split';
  ASSERT NOT EXISTS (SELECT 1 FROM analytics.site_daily WHERE site_id = '00000000-0000-4000-8000-0000000000b1'),
    'refresh for one site never writes another';
  ASSERT (SELECT views FROM analytics.page_daily WHERE site_id = '00000000-0000-4000-8000-0000000000a1'
          AND day = '2026-12-01' AND path = '/pricing') = 2;
END $$;
-- Refresh is idempotent.
SELECT analytics.refresh_rollups('00000000-0000-4000-8000-0000000000a1', '2026-12-01', '2026-12-02');
DO $$ BEGIN
  ASSERT (SELECT visits FROM analytics.site_daily WHERE day = '2026-12-01'
          AND site_id = '00000000-0000-4000-8000-0000000000a1') = 3;
END $$;
-- Nobody but service_role and the owner can see or call any of it.
DO $$ BEGIN
  ASSERT NOT has_schema_privilege('anon', 'analytics', 'USAGE');
  ASSERT NOT has_schema_privilege('authenticated', 'analytics', 'USAGE');
  ASSERT NOT has_function_privilege('authenticated', 'analytics.refresh_rollups(uuid,date,date)', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'analytics.refresh_rollups(uuid,date,date)', 'EXECUTE');
END $$;
```

```js
// tests/foundation/analytics-layer.test.mjs
// Rollups in database A use the dashboard's definitions and stay closed to anon/authenticated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: analytics rollups match the overview definitions', async () => {
  const db = new PGlite();
  const sql = read('./analytics-layer.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try { await assert.doesNotReject(db.exec(sql)); } finally { await db.close(); }
});

test('metric definitions are the same text in database A and database B', () => {
  const pick = (s) => [...s.matchAll(/^\s*\('([a-z_]+)',\s*'((?:[^']|'')*)'/gm)].map((m) => `${m[1]}=${m[2]}`).sort();
  const a = pick(read('../../supabase/migrations/20261228000001_analytics_layer.sql'));
  const b = pick(read('../../analytics-db/migrations/0003_metrics_seed.sql'));
  assert.ok(a.length >= 8);
  assert.deepEqual(a, b);
});
```

- [ ] **Step 2:** Run `npm run test:foundation`. Expected: FAIL (migration file missing).
- [ ] **Step 3: Write the migration.**

```sql
-- supabase/migrations/20261228000001_analytics_layer.sql
-- Analytics layer in database A: metric definitions and daily rollups that database B mirrors.
-- Not exposed through PostgREST; only service_role (edge functions) reaches it via public wrapper RPCs (20261228000002).

CREATE SCHEMA IF NOT EXISTS analytics;
REVOKE ALL ON SCHEMA analytics FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA analytics TO service_role;

CREATE TABLE analytics.metrics (
  name text PRIMARY KEY, expression text NOT NULL, unit text NOT NULL, description text NOT NULL
);
INSERT INTO analytics.metrics (name, expression, unit, description) VALUES
  ('visits', 'sum(visits)', 'count', 'Sessions that started in the period.'),
  ('visitors', 'sum(visitors)', 'count', 'Distinct visitors per day, summed over days (not deduplicated across days).'),
  ('page_views', 'sum(page_views)', 'count', 'Page views, excluding admin and preview URLs.'),
  ('bounce_rate', 'sum(bounces)::numeric / nullif(sum(visits), 0)', 'ratio', 'Share of visits with at most one page view.'),
  ('engagement_rate', 'sum(engaged_visits)::numeric / nullif(sum(visits), 0)', 'ratio', 'Share of visits of at least 10 s, at least 2 page views or a conversion.'),
  ('conversions', 'sum(conversions)', 'count', 'Conversion events recorded in the period.'),
  ('ai_training', 'sum(ai_training)', 'count', 'Requests from AI training crawlers.'),
  ('ai_agentic', 'sum(ai_agentic)', 'count', 'Requests from AI agents acting for a user.'),
  ('ai_citation', 'sum(ai_citation)', 'count', 'Requests from AI search and citation crawlers.'),
  ('ai_other', 'sum(ai_other)', 'count', 'AI requests the registry did not classify.');

CREATE TABLE analytics.site_daily (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, day date NOT NULL,
  visits integer NOT NULL, visitors integer NOT NULL, page_views integer NOT NULL, bounces integer NOT NULL,
  engaged_visits integer NOT NULL, conversions integer NOT NULL, ai_training integer NOT NULL,
  ai_agentic integer NOT NULL, ai_citation integer NOT NULL, ai_other integer NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (site_id, day)
);
CREATE TABLE analytics.page_daily (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, day date NOT NULL, path text NOT NULL,
  views integer NOT NULL, visits integer NOT NULL, PRIMARY KEY (site_id, day, path)
);
CREATE TABLE analytics.source_daily (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, day date NOT NULL, source text NOT NULL,
  medium text NOT NULL, visits integer NOT NULL, bounces integer NOT NULL, conversions integer NOT NULL,
  PRIMARY KEY (site_id, day, source, medium)
);
CREATE TABLE analytics.bot_daily (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, day date NOT NULL, bot_name text NOT NULL,
  request_type text NOT NULL, hits integer NOT NULL, js_executed integer NOT NULL, probe_triggered integer NOT NULL,
  PRIMARY KEY (site_id, day, bot_name, request_type)
);
ALTER TABLE analytics.metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics.site_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics.page_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics.source_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics.bot_daily ENABLE ROW LEVEL SECURITY;
-- No policies: only service_role (BYPASSRLS) and SECURITY DEFINER functions read these tables.
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO service_role;

CREATE FUNCTION analytics.is_internal_url(p_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_url LIKE '%wp-admin%' OR p_url LIKE '%wp-login%' OR p_url LIKE '%elementor-preview%'
      OR p_url LIKE '%elementor=%' OR p_url LIKE '%preview=true%'
$$;
CREATE FUNCTION analytics.url_path(p_url text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(nullif(split_part(regexp_replace(p_url, '^https?://[^/]+', ''), '?', 1), ''), '/')
$$;

CREATE FUNCTION analytics.refresh_rollups(p_site_id uuid, p_from date, p_to date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_to < p_from OR p_to - p_from > 400 THEN RAISE EXCEPTION 'range must be 0..400 days'; END IF;
  DELETE FROM analytics.site_daily   WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;
  DELETE FROM analytics.page_daily   WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;
  DELETE FROM analytics.source_daily WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;
  DELETE FROM analytics.bot_daily    WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;

  WITH s AS (
    SELECT ts.id, ts.started_at::date AS day, ts.session_id, coalesce(ts.page_views, 0) AS pv,
           coalesce(ts.duration_seconds, 0) AS dur,
           EXISTS (SELECT 1 FROM public.conversion_events ce WHERE ce.session_id = ts.session_id AND ce.site_id = p_site_id) AS conv
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id AND ts.started_at >= p_from AND ts.started_at < p_to + 1
  ), days AS (SELECT generate_series(p_from, p_to, '1 day')::date AS day)
  INSERT INTO analytics.site_daily (site_id, day, visits, visitors, page_views, bounces, engaged_visits, conversions,
                                    ai_training, ai_agentic, ai_citation, ai_other)
  SELECT p_site_id, d.day,
    (SELECT count(*) FROM s WHERE s.day = d.day),
    (SELECT count(DISTINCT s.session_id) FROM s WHERE s.day = d.day),
    (SELECT count(*) FROM public.page_views pv WHERE pv.site_id = p_site_id
       AND pv.viewed_at >= d.day AND pv.viewed_at < d.day + 1 AND NOT analytics.is_internal_url(pv.url)),
    (SELECT count(*) FROM s WHERE s.day = d.day AND s.pv <= 1),
    (SELECT count(*) FROM s WHERE s.day = d.day AND (s.dur >= 10 OR s.pv >= 2 OR s.conv)),
    (SELECT count(*) FROM public.conversion_events ce WHERE ce.site_id = p_site_id
       AND ce.created_at >= d.day AND ce.created_at < d.day + 1),
    (SELECT count(*) FILTER (WHERE request_type = 'training') FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.detected_at >= d.day AND b.detected_at < d.day + 1),
    (SELECT count(*) FILTER (WHERE request_type = 'agentic')  FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.detected_at >= d.day AND b.detected_at < d.day + 1),
    (SELECT count(*) FILTER (WHERE request_type = 'citation') FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.detected_at >= d.day AND b.detected_at < d.day + 1),
    (SELECT count(*) FILTER (WHERE request_type IS NULL OR request_type NOT IN ('training','agentic','citation'))
       FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.detected_at >= d.day AND b.detected_at < d.day + 1)
  FROM days d;

  INSERT INTO analytics.page_daily (site_id, day, path, views, visits)
  SELECT p_site_id, pv.viewed_at::date, analytics.url_path(pv.url), count(*), count(DISTINCT pv.session_id)
  FROM public.page_views pv
  WHERE pv.site_id = p_site_id AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1 AND NOT analytics.is_internal_url(pv.url)
  GROUP BY 2, 3;

  INSERT INTO analytics.source_daily (site_id, day, source, medium, visits, bounces, conversions)
  SELECT p_site_id, ts.started_at::date,
         coalesce(nullif(ts.utm_source, ''), nullif(substring(ts.referrer from '^https?://([^/:?#]+)'), ''), '(direct)'),
         coalesce(nullif(ts.utm_medium, ''), '(none)'),
         count(*), count(*) FILTER (WHERE coalesce(ts.page_views, 0) <= 1),
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.conversion_events ce WHERE ce.session_id = ts.session_id AND ce.site_id = p_site_id))
  FROM public.tracking_sessions ts
  WHERE ts.site_id = p_site_id AND ts.started_at >= p_from AND ts.started_at < p_to + 1
  GROUP BY 2, 3, 4;

  INSERT INTO analytics.bot_daily (site_id, day, bot_name, request_type, hits, js_executed, probe_triggered)
  SELECT p_site_id, b.detected_at::date, coalesce(b.bot_name, '(unknown)'), coalesce(b.request_type, 'unclassified'),
         count(*), count(*) FILTER (WHERE b.js_executed), count(*) FILTER (WHERE b.probe_triggered)
  FROM public.ai_bot_traffic b
  WHERE b.site_id = p_site_id AND b.detected_at >= p_from AND b.detected_at < p_to + 1
  GROUP BY 2, 3, 4;
END $$;

CREATE FUNCTION analytics.refresh_recent() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s uuid; BEGIN
  FOR s IN SELECT id FROM public.sites LOOP
    PERFORM analytics.refresh_rollups(s, (now() AT TIME ZONE 'utc')::date - 1, (now() AT TIME ZONE 'utc')::date);
  END LOOP;
END $$;

-- The global default grants EXECUTE to PUBLIC and cannot be changed per schema without touching other apps: revoke per function.
REVOKE ALL ON FUNCTION analytics.is_internal_url(text), analytics.url_path(text),
  analytics.refresh_rollups(uuid, date, date), analytics.refresh_recent() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION analytics.refresh_rollups(uuid, date, date) TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('analytics-refresh-recent', '7 * * * *', $job$ SELECT analytics.refresh_recent(); $job$);
  END IF;
END $$;
```

  Note: the per-day `site_daily` subqueries are written for clarity. If `EXPLAIN ANALYZE` on the largest site (run in
  the SQL editor, read-only) exceeds 2 s for two days, rewrite them as grouped CTEs. The test does not change.
  Also add `analytics-db/migrations/0003_metrics_seed.sql` to B with the same `INSERT … VALUES` block (run as
  `SET LOCAL ROLE analytics_owner`).

- [ ] **Step 4:** Run `npm run test:foundation`. Expected: PASS.
- [ ] **Step 5:** Run `supabase db push --remote --dry-run` and confirm that only `20261228000001` is listed. Do not push yet;
  push together with Task 8.
- [ ] **Step 6: Commit.**

```bash
git add supabase/migrations/20261228000001_analytics_layer.sql analytics-db/migrations/0003_metrics_seed.sql tests/foundation/analytics-layer.*
git commit -m "feat(analytics): rollups and metric definitions in database A"
```

---

### Task 8: Database A, export RPCs, deletion log and sync cron

**Files:**
- Create `supabase/migrations/20261228000002_analytics_export.sql`
- Extend `tests/foundation/analytics-layer.sql`

Erasure and deletion propagation are not in the spec; they are added here. Rows deleted in A (retention, erasure,
site deletion) are logged per enabled site and deleted in B by the next sync.

- [ ] **Step 1: Add the failing assertions.**

```sql
-- appended to tests/foundation/analytics-layer.sql
INSERT INTO analytics.analytics_db_sites (site_id) VALUES ('00000000-0000-4000-8000-0000000000a1');
DELETE FROM public.page_views WHERE site_id = '00000000-0000-4000-8000-0000000000a1' AND url LIKE '%/pricing%';
DELETE FROM public.page_views WHERE site_id = '00000000-0000-4000-8000-0000000000b1';
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM analytics.deletion_log WHERE source = 'page_views') = 2, 'only the enabled site is logged';
  ASSERT NOT EXISTS (SELECT 1 FROM analytics.deletion_log WHERE site_id = '00000000-0000-4000-8000-0000000000b1');
  ASSERT NOT has_function_privilege('authenticated', 'public.analytics_export_rows(uuid,text,timestamptz,integer)', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.analytics_export_rows(uuid,text,timestamptz,integer)', 'EXECUTE');
  ASSERT has_function_privilege('service_role', 'public.analytics_export_rows(uuid,text,timestamptz,integer)', 'EXECUTE');
END $$;
DO $$ BEGIN
  PERFORM public.analytics_export_rows('00000000-0000-4000-8000-0000000000b1', 'sessions', 'epoch', 10);
  RAISE EXCEPTION 'export for a site that is not enabled must fail';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'site not enabled%' THEN RAISE; END IF;
END $$;
```

- [ ] **Step 2:** Run `npm run test:foundation`. Expected: FAIL.
- [ ] **Step 3: Write the migration.**

```sql
-- supabase/migrations/20261228000002_analytics_export.sql
-- What the analytics-sync function reads. Only sites on analytics_db_sites are exported (pilot: Expandtalk's own).

CREATE TABLE analytics.analytics_db_sites (
  site_id    uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  enabled_by text NOT NULL DEFAULT current_user
);
CREATE TABLE analytics.deletion_log (
  id bigserial PRIMARY KEY, site_id uuid NOT NULL, source text NOT NULL, source_id text NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deletion_log_site_id_idx ON analytics.deletion_log (site_id, id);
ALTER TABLE analytics.analytics_db_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics.deletion_log ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION analytics.log_deletions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO analytics.deletion_log (site_id, source, source_id)
  SELECT o.site_id, TG_ARGV[0], o.id::text FROM old_rows o
  WHERE o.site_id IN (SELECT site_id FROM analytics.analytics_db_sites);
  RETURN NULL;
END $$;
-- Sessions are keyed in B by tracking_sessions.session_id (the visit key page views and conversions use).
CREATE FUNCTION analytics.log_session_deletions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO analytics.deletion_log (site_id, source, source_id)
  SELECT o.site_id, 'sessions', o.session_id FROM old_rows o
  WHERE o.site_id IN (SELECT site_id FROM analytics.analytics_db_sites);
  RETURN NULL;
END $$;
CREATE TRIGGER analytics_deletions AFTER DELETE ON public.tracking_sessions
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.log_session_deletions();
CREATE TRIGGER analytics_deletions AFTER DELETE ON public.page_views
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.log_deletions('page_views');
CREATE TRIGGER analytics_deletions AFTER DELETE ON public.ai_bot_traffic
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.log_deletions('ai_bot_hits');
CREATE TRIGGER analytics_deletions AFTER DELETE ON public.form_sessions
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.log_deletions('form_sessions');
CREATE TRIGGER analytics_deletions AFTER DELETE ON public.conversion_events
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.log_deletions('conversions');

-- One export RPC, a fixed column list per source. No raw ids leave as such; sync hashes them before B sees them.
CREATE FUNCTION public.analytics_export_rows(p_site_id uuid, p_source text, p_since timestamptz, p_limit integer)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM analytics.analytics_db_sites WHERE site_id = p_site_id) THEN
    RAISE EXCEPTION 'site not enabled for the analytics database';
  END IF;
  IF p_limit NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'limit must be 1..5000'; END IF;
  IF p_source = 'sessions' THEN RETURN QUERY
    SELECT jsonb_build_object('id', ts.session_id, 'ts', ts.last_activity, 'started_at', ts.started_at,
      'duration_seconds', ts.duration_seconds, 'page_views', ts.page_views, 'device_type', ts.device_type,
      'browser', ts.browser, 'os', ts.os, 'country_code', ts.country_code, 'referrer', ts.referrer,
      'utm_source', ts.utm_source, 'utm_medium', ts.utm_medium, 'utm_campaign', ts.utm_campaign,
      'converted', EXISTS (SELECT 1 FROM public.conversion_events ce WHERE ce.session_id = ts.session_id AND ce.site_id = p_site_id),
      'landing_url', (SELECT pv.url FROM public.page_views pv WHERE pv.session_id = ts.id ORDER BY pv.viewed_at LIMIT 1))
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id AND coalesce(ts.last_activity, ts.started_at) >= p_since
    ORDER BY coalesce(ts.last_activity, ts.started_at) LIMIT p_limit;
  ELSIF p_source = 'page_views' THEN RETURN QUERY
    SELECT jsonb_build_object('id', pv.id, 'ts', pv.viewed_at, 'session', ts.session_id, 'url', pv.url,
      'time_on_page', pv.time_on_page, 'scroll_depth', pv.scroll_depth, 'exit_page', pv.exit_page)
    FROM public.page_views pv LEFT JOIN public.tracking_sessions ts ON ts.id = pv.session_id
    WHERE pv.site_id = p_site_id AND pv.viewed_at >= p_since AND NOT analytics.is_internal_url(pv.url)
    ORDER BY pv.viewed_at LIMIT p_limit;
  ELSIF p_source = 'ai_bot_hits' THEN RETURN QUERY
    SELECT jsonb_build_object('id', b.id, 'ts', b.detected_at, 'url', b.url, 'bot_name', b.bot_name,
      'request_type', b.request_type, 'source', b.source, 'js_executed', b.js_executed, 'probe_triggered', b.probe_triggered)
    FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.detected_at >= p_since
    ORDER BY b.detected_at LIMIT p_limit;
  ELSIF p_source = 'form_sessions' THEN RETURN QUERY
    SELECT jsonb_build_object('id', f.id, 'ts', coalesce(f.completed_at, f.abandoned_at, f.started_at, f.created_at),
      'session', f.session_id, 'form_id', f.form_id, 'form_type', f.form_type, 'started_at', f.started_at,
      'completed', f.completed_at IS NOT NULL, 'abandoned', f.abandoned_at IS NOT NULL, 'completion_time', f.completion_time,
      'fields_completed', f.fields_completed, 'total_fields', f.total_fields, 'error_count', f.error_count, 'device_type', f.device_type)
    FROM public.form_sessions f
    WHERE f.site_id = p_site_id AND coalesce(f.completed_at, f.abandoned_at, f.started_at, f.created_at) >= p_since
    ORDER BY coalesce(f.completed_at, f.abandoned_at, f.started_at, f.created_at) LIMIT p_limit;
  ELSIF p_source = 'conversions' THEN RETURN QUERY
    SELECT jsonb_build_object('id', c.id, 'ts', c.created_at, 'session', c.session_id, 'event_name', c.event_name,
      'event_type', c.event_type, 'event_value', c.event_value, 'lead_quality', c.lead_quality)
    FROM public.conversion_events c WHERE c.site_id = p_site_id AND c.created_at >= p_since
    ORDER BY c.created_at LIMIT p_limit;
  ELSIF p_source IN ('site_daily', 'page_daily', 'source_daily', 'bot_daily') THEN RETURN QUERY
    EXECUTE format('SELECT to_jsonb(r) - ''refreshed_at'' FROM analytics.%I r WHERE r.site_id = $1 AND r.day >= ($2)::date
                    ORDER BY r.day LIMIT $3', p_source) USING p_site_id, p_since, p_limit;
  ELSE
    RAISE EXCEPTION 'unknown source %', p_source;
  END IF;
END $$;

CREATE FUNCTION public.analytics_export_deletions(p_after bigint, p_limit integer)
RETURNS TABLE (id bigint, site_id uuid, source text, source_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.site_id, d.source, d.source_id FROM analytics.deletion_log d WHERE d.id > p_after ORDER BY d.id
  LIMIT least(p_limit, 5000)
$$;
CREATE FUNCTION public.analytics_ack_deletions(p_upto bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM analytics.deletion_log WHERE id <= p_upto
$$;
CREATE FUNCTION public.analytics_export_sites()
RETURNS TABLE (site_id uuid, host text, retention_days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.site_id, s.domain, coalesce(g.data_retention_days, 365)
  FROM analytics.analytics_db_sites a JOIN public.sites s ON s.id = a.site_id
  LEFT JOIN public.gdpr_settings g ON g.site_id = a.site_id
$$;

REVOKE ALL ON FUNCTION analytics.log_deletions(), analytics.log_session_deletions(),
  public.analytics_export_rows(uuid, text, timestamptz, integer), public.analytics_export_deletions(bigint, integer),
  public.analytics_ack_deletions(bigint), public.analytics_export_sites() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_export_rows(uuid, text, timestamptz, integer),
  public.analytics_export_deletions(bigint, integer), public.analytics_ack_deletions(bigint),
  public.analytics_export_sites() TO service_role;

-- Cron: hourly, same secret pattern as site-uptime (20261130000001).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault')
     AND NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'analytics_sync_cron_secret') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'analytics_sync_cron_secret',
                                'Shared secret for the analytics-sync cron');
  END IF;
END $$;

CREATE FUNCTION public.analytics_sync_cron_secret_matches(p_secret text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'analytics_sync_cron_secret' AND decrypted_secret = p_secret)
$$;
REVOKE ALL ON FUNCTION public.analytics_sync_cron_secret_matches(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_sync_cron_secret_matches(text) TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    PERFORM cron.schedule('analytics-sync', '17 * * * *', $job$
      SELECT net.http_post(
        url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/analytics-sync',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'analytics_sync_cron_secret')),
        body := '{}'::jsonb, timeout_milliseconds := 120000);
    $job$);
  END IF;
END $$;
```

  Before writing, check the real names of `sites.domain` and `gdpr_settings.site_id` in
  `src/integrations/supabase/types.ts` and adapt.
  `refresh_recent` runs at :07 and sync at :17, so the rollups are fresh when they are exported. Lag is at most about 1 h.

- [ ] **Step 4:** Run `npm run test:foundation`. Expected: PASS.
- [ ] **Step 5:** Add `analytics-sync` to `supabase/config.toml` with `verify_jwt = false`, since the cron secret guards it.
  It is written in Task 9.
- [ ] **Step 6:** Run `supabase db push --remote --dry-run` and confirm that exactly `20261228000001` and `20261228000002`
  are listed. Then run `supabase db push --remote --yes`. The cron job fails harmlessly (404) until Task 9 deploys the
  function. Check with `select jobname, schedule from cron.job where jobname like 'analytics-%'`.
- [ ] **Step 7: Commit.**

```bash
git add supabase/migrations/20261228000002_analytics_export.sql tests/foundation/analytics-layer.sql supabase/config.toml
git commit -m "feat(analytics): export RPCs, deletion log and hourly sync cron"
```

---

### Task 9: `analytics-sync` edge function (pseudonymise, load, delete, retention, roles)

**Files:**
- Create `supabase/functions/_shared/analytics-db/deps.ts`
- Create `supabase/functions/_shared/analytics-db/pseudonymise.js`
- Create `supabase/functions/analytics-sync/index.ts`
- Create `tests/foundation/analytics-pseudonymise.test.mjs`
- Create `tests/foundation/analytics-db-pins.test.mjs`

- [ ] **Step 1: Write the failing tests.**

```js
// tests/foundation/analytics-pseudonymise.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteKey, pseudoKey, cleanSessionRow, cleanPageViewRow } from '../../supabase/functions/_shared/analytics-db/pseudonymise.js';

const SECRET = 'cd'.repeat(32);
const A1 = '00000000-0000-4000-8000-0000000000a1';
const B1 = '00000000-0000-4000-8000-0000000000b1';

test('the same source id gives different keys on different sites', async () => {
  const ka = await pseudoKey(await siteKey(SECRET, A1), 'session', 'sess-1');
  const kb = await pseudoKey(await siteKey(SECRET, B1), 'session', 'sess-1');
  assert.notEqual(ka, kb);
  assert.match(ka, /^[0-9a-f]{32}$/);
});

test('session rows lose ids, query strings and identifying UTM values', async () => {
  const key = await siteKey(SECRET, A1);
  const row = await cleanSessionRow(key, 'shop.example', {
    id: 'sess-1', started_at: '2026-12-01T10:00:00Z', duration_seconds: 30, page_views: 2,
    referrer: 'https://shop.example/x', utm_source: 'news', utm_medium: 'email', utm_campaign: 'jane.doe@example.com',
    landing_url: 'https://shop.example/order/123456789?token=abc', converted: false,
    device_type: 'mobile', browser: 'Safari', os: 'iOS', country_code: 'SE',
  });
  assert.equal(row.source, 'news');
  assert.equal(row.campaign, null, 'emails never reach B');
  assert.equal(row.landing_path, '/order/:id');
  assert.equal(row.is_bounce, false);
  assert.equal(row.is_engaged, true);
  assert.ok(!JSON.stringify(row).includes('sess-1'));
});

test('page view rows keep only the masked path', async () => {
  const row = await cleanPageViewRow(await siteKey(SECRET, A1), {
    id: 'pv-1', ts: '2026-12-01T10:00:00Z', session: 'sess-1', url: 'https://shop.example/u/0b2f9c1e-1111-4111-8111-111111111111/?q=x',
    time_on_page: 5, scroll_depth: 50, exit_page: true,
  });
  assert.equal(row.path, '/u/:id');
  assert.equal(row.day, '2026-12-01');
});
```

```js
// tests/foundation/analytics-db-pins.test.mjs
// postgres and libpg-query are imported in one place, pinned to the version in package-lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const deps = readFileSync('supabase/functions/_shared/analytics-db/deps.ts', 'utf8');

test('deps.ts pins the same versions as package-lock', () => {
  for (const name of ['postgres', 'libpg-query']) {
    const v = lock.packages[`node_modules/${name}`].version;
    assert.match(deps, new RegExp(`npm:${name}@${v.replace(/\./g, '\\.')}['"]`), `${name}@${v}`);
  }
});

test('no other file imports postgres or libpg-query', () => {
  const walk = (d) => readdirSync(d).flatMap((f) => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]);
  for (const f of walk('supabase/functions')) {
    if (f.replace(/\\/g, '/').endsWith('_shared/analytics-db/deps.ts')) continue;
    assert.doesNotMatch(readFileSync(f, 'utf8'), /npm:(postgres|libpg-query)@/, f);
  }
});
```

- [ ] **Step 2:** Run `npm run test:foundation`. Expected: FAIL.
- [ ] **Step 3: Implement.**

```ts
// supabase/functions/_shared/analytics-db/deps.ts
// The only import of these packages. Versions must match package-lock (tests/foundation/analytics-db-pins.test.mjs).
export { default as postgres } from 'npm:postgres@3.4.7';
export { loadModule, parseSync } from 'npm:libpg-query@17.7.4';
```

```js
// supabase/functions/_shared/analytics-db/pseudonymise.js
// Rows from database A, made safe for database B. Plain JS so Node tests and Deno share it.
import { cleanPath, cleanText, looksIdentifying, referrerSource } from '../aggregate.js';

const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}

export async function siteKey(secretHex, siteId) { return hmac(fromHex(secretHex), `site:${siteId}`); }
export async function pseudoKey(key, kind, id) {
  return id == null ? null : hex(await hmac(key, `${kind}:${id}`)).slice(0, 32);
}

const day = (ts) => new Date(ts).toISOString().slice(0, 10);
const safe = (v, max = 100) => { const t = cleanText(v, max); return t && !looksIdentifying(t) ? t : null; };

export async function cleanSessionRow(key, siteHost, r) {
  const source = safe(r.utm_source) ?? referrerSource(r.referrer, siteHost) ?? '(direct)';
  return {
    session_key: await pseudoKey(key, 'session', r.id), started_at: r.started_at, day: day(r.started_at),
    duration_seconds: r.duration_seconds ?? null, page_views: r.page_views ?? 0,
    device_type: safe(r.device_type, 20), browser: safe(r.browser, 40), os: safe(r.os, 40),
    country_code: /^[A-Z]{2}$/.test(r.country_code ?? '') ? r.country_code : null,
    source, medium: safe(r.utm_medium), campaign: safe(r.utm_campaign),
    landing_path: r.landing_url ? cleanPath(r.landing_url) : null,
    is_bounce: (r.page_views ?? 0) <= 1,
    is_engaged: (r.duration_seconds ?? 0) >= 10 || (r.page_views ?? 0) >= 2 || !!r.converted,
    converted: !!r.converted,
  };
}

export async function cleanPageViewRow(key, r) {
  return {
    row_key: await pseudoKey(key, 'page_views', r.id), session_key: await pseudoKey(key, 'session', r.session),
    viewed_at: r.ts, day: day(r.ts), path: cleanPath(r.url), time_on_page: r.time_on_page ?? null,
    scroll_depth: r.scroll_depth ?? null, is_exit: r.exit_page ?? null,
  };
}

export async function cleanBotRow(key, r) {
  return {
    row_key: await pseudoKey(key, 'ai_bot_hits', r.id), detected_at: r.ts, day: day(r.ts),
    path: r.url ? cleanPath(r.url) : null, bot_name: safe(r.bot_name, 60) ?? '(unknown)',
    request_type: safe(r.request_type, 20) ?? 'unclassified', source: safe(r.source, 30),
    js_executed: r.js_executed ?? null, probe_triggered: r.probe_triggered ?? null,
  };
}

export async function cleanFormRow(key, r) {
  return {
    row_key: await pseudoKey(key, 'form_sessions', r.id), session_key: await pseudoKey(key, 'session', r.session),
    form_key: await pseudoKey(key, 'form', r.form_id), form_type: safe(r.form_type, 40), started_at: r.started_at ?? null,
    day: day(r.ts), completed: !!r.completed, abandoned: !!r.abandoned, completion_time: r.completion_time ?? null,
    fields_completed: r.fields_completed ?? null, total_fields: r.total_fields ?? null,
    error_count: r.error_count ?? null, device_type: safe(r.device_type, 20),
  };
}

export async function cleanConversionRow(key, r) {
  return {
    row_key: await pseudoKey(key, 'conversions', r.id), session_key: await pseudoKey(key, 'session', r.session),
    created_at: r.ts, day: day(r.ts), event_name: safe(r.event_name, 80), event_type: safe(r.event_type, 40),
    event_value: typeof r.event_value === 'number' ? r.event_value : null, lead_quality: safe(r.lead_quality, 30),
  };
}
```

  Check the exact signatures of `cleanPath`, `cleanText` and `referrerSource` in `_shared/aggregate.js` before wiring.
  `referrerSource` returns `null` for an own-host referrer, so the session gets `(direct)` as in `observed_channel`.

```ts
// supabase/functions/analytics-sync/index.ts
// Hourly: copies pseudonymised rows and rollups of enabled sites from database A to database B,
// applies deletions and retention, and makes sure each enabled site has its login role.
import { createServiceClient } from '../_shared/supabase.ts';
import { postgres } from '../_shared/analytics-db/deps.ts';
import { ensureSiteRole } from '../_shared/analytics-db/roles.ts';
import * as P from '../_shared/analytics-db/pseudonymise.js';

const BATCH = 5000;
const OVERLAP_MS = 2 * 3600_000;
const ROW_SOURCES = {
  page_views: { table: 'page_views', clean: P.cleanPageViewRow },
  ai_bot_hits: { table: 'ai_bot_hits', clean: P.cleanBotRow },
  form_sessions: { table: 'form_sessions', clean: P.cleanFormRow },
  conversions: { table: 'conversions', clean: P.cleanConversionRow },
} as const;
const ROLLUPS = ['site_daily', 'page_daily', 'source_daily', 'bot_daily'] as const;

Deno.serve(async (req) => {
  const supa = createServiceClient();
  const { data: ok } = await supa.rpc('analytics_sync_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') ?? '' });
  if (ok !== true) return new Response('forbidden', { status: 403 });

  const loader = postgres(Deno.env.get('ANALYTICS_DB_LOADER_URL')!, { max: 1, prepare: false, ssl: 'require' });
  const admin = postgres(Deno.env.get('ANALYTICS_DB_ADMIN_URL')!, { max: 1, prepare: false, ssl: 'require' });
  const report: Record<string, unknown> = {};
  try {
    const { data: sites, error } = await supa.rpc('analytics_export_sites');
    if (error) throw error;
    for (const s of sites ?? []) {
      await ensureSiteRole(admin, s.site_id, Deno.env.get('ANALYTICS_ROLE_SECRET')!);
      const key = await P.siteKey(Deno.env.get('ANALYTICS_PSEUDO_SECRET')!, s.site_id);
      report[s.site_id] = await syncSite(supa, loader, key, s);
    }
    report.deletions = await applyDeletions(supa, loader);
    // Sites removed from the pilot: drop their role and rows.
    const enabled = new Set((sites ?? []).map((s: { site_id: string }) => s.site_id));
    for (const r of await admin`select site_id from analytics_private.role_sites`) {
      if (!enabled.has(r.site_id)) await purgeSite(loader, admin, r.site_id);
    }
    return Response.json({ ok: true, report });
  } catch (e) {
    console.error('analytics-sync failed', (e as Error).message);
    return Response.json({ ok: false }, { status: 500 });
  } finally {
    await loader.end(); await admin.end();
  }
});

async function watermark(loader, siteId: string, source: string): Promise<string> {
  const [r] = await loader`select watermark from analytics_private.sync_state where site_id = ${siteId} and source = ${source}`;
  return r ? new Date(r.watermark.getTime() - OVERLAP_MS).toISOString() : '1970-01-01T00:00:00Z';
}

async function syncSite(supa, loader, key: Uint8Array, s: { site_id: string; host: string; retention_days: number }) {
  const counts: Record<string, number> = {};
  const sources = { sessions: { table: 'sessions', clean: (k, r) => P.cleanSessionRow(k, s.host, r) }, ...ROW_SOURCES };
  for (const [source, { table, clean }] of Object.entries(sources)) {
    let since = await watermark(loader, s.site_id, source);
    counts[source] = 0;
    for (;;) {
      const { data, error } = await supa.rpc('analytics_export_rows', { p_site_id: s.site_id, p_source: source, p_since: since, p_limit: BATCH });
      if (error) throw error;
      if (!data?.length) break;
      const rows = await Promise.all(data.map(async (r) => ({ site_id: s.site_id, ...(await clean(key, r)) })));
      const pk = table === 'sessions' ? ['site_id', 'session_key'] : ['site_id', 'row_key'];
      await upsert(loader, table, rows, pk);
      counts[source] += rows.length;
      since = data[data.length - 1].ts;
      await loader`insert into analytics_private.sync_state (site_id, source, watermark) values (${s.site_id}, ${source}, ${since})
                   on conflict (site_id, source) do update set watermark = excluded.watermark, updated_at = now()`;
      if (data.length < BATCH) break;
    }
  }
  const from = new Date(Date.now() - 2 * 86400_000).toISOString();
  for (const t of ROLLUPS) {
    const { data, error } = await supa.rpc('analytics_export_rows', { p_site_id: s.site_id, p_source: t, p_since: from, p_limit: BATCH });
    if (error) throw error;
    await loader.unsafe(`delete from analytics.${t} where site_id = $1 and day >= $2::date`, [s.site_id, from]);
    if (data?.length) await upsert(loader, t, data, null);
  }
  for (const t of ['sessions', 'page_views', 'ai_bot_hits', 'form_sessions', 'conversions', ...ROLLUPS]) {
    await loader.unsafe(`delete from analytics.${t} where site_id = $1 and day < current_date - $2::int`, [s.site_id, s.retention_days]);
  }
  return counts;
}

async function upsert(loader, table: string, rows: Record<string, unknown>[], pk: string[] | null) {
  const cols = Object.keys(rows[0]);
  const conflict = pk ? ` on conflict (${pk.join(',')}) do update set ${cols.filter((c) => !pk.includes(c)).map((c) => `${c} = excluded.${c}`).join(', ')}` : '';
  await loader`insert into ${loader('analytics.' + table)} ${loader(rows, cols)}`.then(() => {}, async (e) => {
    if (!pk || e.code !== '23505') throw e;
    await loader.unsafe(`insert into analytics.${table} (${cols.join(',')}) select * from json_populate_recordset(null::analytics.${table}, $1)${conflict}`, [JSON.stringify(rows)]);
  });
}

async function applyDeletions(supa, loader) {
  let after = 0, n = 0;
  const keys = new Map<string, Uint8Array>();
  for (;;) {
    const { data, error } = await supa.rpc('analytics_export_deletions', { p_after: after, p_limit: 5000 });
    if (error) throw error;
    if (!data?.length) break;
    for (const d of data) {
      if (!keys.has(d.site_id)) keys.set(d.site_id, await P.siteKey(Deno.env.get('ANALYTICS_PSEUDO_SECRET')!, d.site_id));
      const key = keys.get(d.site_id)!;
      if (d.source === 'sessions') {
        const sk = await P.pseudoKey(key, 'session', d.source_id);
        await loader`delete from analytics.sessions where site_id = ${d.site_id} and session_key = ${sk}`;
      } else {
        const rk = await P.pseudoKey(key, d.source, d.source_id);
        await loader.unsafe(`delete from analytics.${d.source} where site_id = $1 and row_key = $2`, [d.site_id, rk]);
      }
      n++;
    }
    after = data[data.length - 1].id;
    const { error: ackErr } = await supa.rpc('analytics_ack_deletions', { p_upto: after });
    if (ackErr) throw ackErr;
  }
  return n;
}

async function purgeSite(loader, admin, siteId: string) {
  for (const t of ['sessions', 'page_views', 'ai_bot_hits', 'form_sessions', 'conversions', ...ROLLUPS]) {
    await loader.unsafe(`delete from analytics.${t} where site_id = $1`, [siteId]);
  }
  await loader`delete from analytics_private.sync_state where site_id = ${siteId}`;
  const { dropSiteRole } = await import('../_shared/analytics-db/roles.ts');
  await dropSiteRole(admin, siteId);
}
```

  Simplify `upsert` while implementing: a plain `insert … on conflict … do update` via `json_populate_recordset` works
  for all tables. The first-try path above is only an illustration of where `ON CONFLICT` goes.
  `d.source` comes from our own trigger arguments (fixed values), but still check it against
  `Object.keys(ROW_SOURCES)` before interpolating.

- [ ] **Step 4:** Run `npm run test:foundation`. Expected: PASS.
- [ ] **Step 5: Spike, run locally against the test database.**
  `supabase functions serve analytics-sync --env-file <scratchpad>/adb.env` with:
  - `ANALYTICS_DB_*` pointing at the docker Postgres from Task 2 (migrated with `migrate.mjs`);
  - `SUPABASE_*` pointing at the local stack from Plan 1, with synthetic sites.

  Call it with the cron secret header. Expected: `ok: true`, row counts > 0, and no rows for a site that is not in
  `analytics_db_sites`. This also proves that `npm:postgres` connects from Deno.
- [ ] **Step 6: Deploy.**
  1. Run `supabase functions deploy analytics-sync`.
  2. Insert **one** Expandtalk-owned site into `analytics.analytics_db_sites` from the SQL editor.
  3. Wait for the next :17 run.
  4. In B, check `select site_id, source, watermark from analytics_private.sync_state` as the loader.
- [ ] **Step 7: Commit.**

```bash
git add supabase/functions/_shared/analytics-db/deps.ts supabase/functions/_shared/analytics-db/pseudonymise.js supabase/functions/analytics-sync tests/foundation/analytics-pseudonymise.test.mjs tests/foundation/analytics-db-pins.test.mjs
git commit -m "feat(analytics-sync): hourly pseudonymised sync from database A to B"
```

---

### Task 10: Isolation suite (two companies, three sites, every relation)

**Files:** Create `tests/analytics-db/isolation.test.mjs`.

- [ ] **Step 1: Write the test.** It loads synthetic rows for `site-a1`, `site-a2` (company A) and `site-b1` (company B)
  into **every** table, creates a role per site and checks each relation the role can see. The list of relations is
  discovered from the catalog, so a new table is covered automatically.

```js
// tests/analytics-db/isolation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, skip, SITES } from './_db.mjs';
import { scramVerifier, derivePassword, newRoleName } from '../../supabase/functions/_shared/analytics-db/scram.js';

const SECRET = 'ef'.repeat(32);

export async function siteRole(db, siteId) {
  const role = newRoleName(); db.track(role);
  const admin = db.admin();
  await admin.unsafe(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${await scramVerifier(await derivePassword(SECRET, role))}'`);
  await admin.unsafe(`GRANT CONNECT ON DATABASE ${db.name} TO ${role}`);
  await admin.unsafe(`ALTER ROLE ${role} SET statement_timeout = '5s'`);
  await admin`insert into analytics_private.role_sites (role_name, site_id) values (${role}, ${siteId})`;
  await admin`select analytics_private.grant_site_role(${role})`;
  await admin.end();
  return { role, connect: async () => db.as(role, await derivePassword(SECRET, role)) };
}

export async function seedAll(db) {
  const ld = db.loader();
  const tables = await ld`select c.relname, array_agg(a.attname order by a.attnum) cols
    from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'analytics' and c.relkind = 'r' and c.relname <> 'metrics' group by c.relname`;
  for (const t of tables) {
    for (const [k, site] of Object.entries(SITES)) {
      // json_populate_record fills every NOT NULL column with a typed default derived from the column type.
      await ld.unsafe(`insert into analytics.${t.relname}
        select (json_populate_record(null::analytics.${t.relname}, $1::json)).*`,
        [JSON.stringify(fakeRow(t.cols, site, k))]);
    }
  }
  await ld.end();
  return tables.map((t) => t.relname);
}

function fakeRow(cols, site, k) {
  const v = { site_id: site, day: '2026-12-01', started_at: '2026-12-01T10:00:00Z', viewed_at: '2026-12-01T10:00:00Z',
    detected_at: '2026-12-01T10:00:00Z', created_at: '2026-12-01T10:00:00Z', session_key: `s-${k}`, row_key: `r-${k}`,
    path: `/${k}`, source: k, medium: k, bot_name: k, request_type: 'training' };
  return Object.fromEntries(cols.map((c) => [c, v[c] ?? (/(visits|visitors|views|hits|bounces|conversions|page_views|ai_|engaged|js_executed|probe_triggered)$/.test(c) ? 1 : /^(is_|completed|abandoned|converted)/.test(c) ? false : null)]));
}

test('each site role sees only its own site in every table and view', { skip }, async () => {
  const db = await freshDb();
  try {
    await seedAll(db);
    const relations = (await db.su`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'analytics' and c.relkind in ('r','v','m') and c.relname <> 'metrics'`).map((r) => r.relname);
    for (const [k, site] of Object.entries(SITES)) {
      const r = await siteRole(db, site);
      const c = await r.connect();
      for (const rel of relations) {
        const rows = await c.unsafe(`select distinct site_id::text from analytics.${rel}`);
        assert.deepEqual(rows.map((x) => x.site_id), [site], `${k} on ${rel}`);
      }
      const [{ n }] = await c`select count(*)::int n from analytics.metrics`;
      assert.ok(n >= 8, 'metric definitions are readable by every site');
      await c.end();
    }
  } finally { await db.close(); }
});

test('two sites of the same company are still isolated from each other', { skip }, async () => {
  const db = await freshDb();
  try {
    await seedAll(db);
    const c = await (await siteRole(db, SITES.a1)).connect();
    const [{ n }] = await c`select count(*)::int n from analytics.sessions where site_id = ${SITES.a2}`;
    assert.equal(n, 0);
    await c.end();
  } finally { await db.close(); }
});
```

- [ ] **Step 2:** Run `npm run test:analytics-db`. Expected: PASS. If `fakeRow` misses a NOT NULL column of a new table,
  the insert fails loudly. Extend `fakeRow`; do not skip the table.
- [ ] **Step 3: Commit.**

```bash
git add tests/analytics-db/isolation.test.mjs
git commit -m "test(analytics-db): per-site isolation across every analytics relation"
```

---

### Task 11: SQL guard (`pg_query` AST, allowlist, normalisation)

**Files:**
- Create `supabase/functions/_shared/sql-guard.js`
- Create `tests/foundation/sql-guard.test.mjs`

This is a **complementary** layer. It gives clear error messages and refuses obvious abuse early, but the barrier is
Tasks 3–6. The function allowlist is stricter than the spec's deny lists.

- [ ] **Step 1: Spike.** Write a 10-line edge function in the scratchpad that imports `loadModule, parseSync` from
  `deps.ts` and parses `select 1`. Run it with `supabase functions serve`. Write the result in the PR:
  - whether the WASM loads;
  - the cold-start time;
  - the bundle size from `supabase functions deploy --dry-run`, if available.

  **If it does not load in the edge runtime, stop.** Write the finding into `provider-decision.md` and choose between
  (a) the `pgsql-parser` pure-JS build, pinned and checked against the same tests, or (b) running the guard in B with
  `EXPLAIN (FORMAT JSON)` as the site role. Then ask Daniel.
- [ ] **Step 2: Write the failing tests.**

```js
// tests/foundation/sql-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, parseSync } from 'libpg-query';
import { checkSql, normalizeSql } from '../../supabase/functions/_shared/sql-guard.js';

await loadModule();
const ok = (q) => assert.deepEqual(checkSql(q, parseSync), { ok: true }, q);
const no = (q, code) => { const r = checkSql(q, parseSync); assert.equal(r.ok, false, q); assert.equal(r.code, code, `${q} → ${r.code}`); };

test('plain analytics queries pass', () => {
  ok('select day, visits from analytics.site_daily where day >= current_date - 30 order by day');
  ok("select path, sum(views) v from analytics.page_daily group by path order by v desc limit 20");
  ok('with t as (select source, sum(visits) v from analytics.source_daily group by 1) select * from t');
  ok("select date_trunc('week', day) w, round(avg(visits), 1) from analytics.site_daily group by 1");
  ok('select coalesce(medium, $$x$$) from analytics.sessions'.replace('$$x$$', "'x'"));
});

test('everything that is not one plain SELECT is refused', () => {
  no('select 1; select 2', 'multiple_statements');
  no('insert into analytics.metrics values (1)', 'not_select');
  no("select set_config('role', 'x', false)", 'function_not_allowed');
  no('select pg_sleep(10)', 'function_not_allowed');
  no('select * from pg_catalog.pg_roles', 'relation_not_allowed');
  no('select * from analytics_private.role_sites', 'relation_not_allowed');
  no('select * from sessions', 'relation_not_allowed');
  no('select * from generate_series(1, 10)', 'from_function');
  no('with recursive r(n) as (select 1 union all select n + 1 from r) select * from r', 'recursive_cte');
  no('select * from analytics.sessions for update', 'locking');
  no('select * into x from analytics.sessions', 'select_into');
  no("select 'analytics.sessions'::regclass", 'cast_not_allowed');
  no('select 1 -- hi', 'comment');
  no('select 1 /* hi */', 'comment');
  no('select $$a$$', 'dollar');
  no("select E'\\x41'", 'literal_prefix');
  no('select analytics.current_site_id()', 'function_not_allowed');
  no('select x from (select pg_catalog.pg_sleep(1) x) s', 'function_not_allowed');
  no('select ' + 'a,'.repeat(6000) + 'a', 'too_long');
});

test('normalisation replaces constants and is stable', () => {
  const a = normalizeSql("select  path from analytics.page_daily where day > '2026-01-01' limit 10", parseSync);
  const b = normalizeSql("SELECT path\nFROM analytics.page_daily WHERE day > '2026-02-02' LIMIT 50", parseSync);
  assert.equal(a, "select path from analytics.page_daily where day > ? limit ?");
  assert.equal(a.toLowerCase(), b.toLowerCase());
});
```

- [ ] **Step 3:** Run `npm run test:foundation`. Expected: FAIL.
- [ ] **Step 4: Implement.**

```js
// supabase/functions/_shared/sql-guard.js
// Second line of defence for cortiq_execute_query. Database roles + FORCE RLS are the barrier;
// this refuses anything that is not one plain SELECT over analytics.* with allowlisted functions.
// `parse` is libpg-query's parseSync (Deno: from deps.ts, Node tests: from the npm package).

export const MAX_SQL_CHARS = 10_000;

const ALLOWED_FUNCTIONS = new Set([
  // aggregates
  'count', 'sum', 'avg', 'min', 'max', 'stddev', 'stddev_samp', 'stddev_pop', 'variance', 'var_samp', 'var_pop',
  'bool_and', 'bool_or', 'every', 'string_agg', 'array_agg', 'percentile_cont', 'percentile_disc', 'mode', 'corr',
  // windows
  'row_number', 'rank', 'dense_rank', 'percent_rank', 'cume_dist', 'ntile', 'lag', 'lead', 'first_value', 'last_value', 'nth_value',
  // numbers
  'round', 'trunc', 'ceil', 'ceiling', 'floor', 'abs', 'sign', 'greatest', 'least', 'nullif', 'coalesce', 'power', 'sqrt', 'ln', 'log', 'exp', 'mod', 'width_bucket',
  // text
  'lower', 'upper', 'length', 'char_length', 'substring', 'substr', 'left', 'right', 'trim', 'btrim', 'ltrim', 'rtrim',
  'replace', 'split_part', 'concat', 'concat_ws', 'position', 'strpos', 'starts_with', 'lpad', 'rpad', 'initcap',
  // dates
  'date_trunc', 'date_part', 'extract', 'now', 'current_date', 'current_timestamp', 'age', 'make_date', 'make_interval',
  'to_char', 'date_bin', 'timezone',
]);
const ALLOWED_SCHEMAS = new Set(['analytics']);
const FORBIDDEN_NODES = {
  RangeFunction: 'from_function', RangeTableFunc: 'from_function', RangeTableSample: 'from_function',
  LockingClause: 'locking', IntoClause: 'select_into', ParamRef: 'parameter',
  XmlExpr: 'function_not_allowed', XmlSerialize: 'function_not_allowed', SQLValueFunction: null,
};
const REG_TYPES = /^reg(class|proc|procedure|oper|operator|type|role|namespace|config|dictionary|collation)$/;

const fail = (code, detail) => ({ ok: false, code, detail });

export function checkSql(sql, parse) {
  if (typeof sql !== 'string' || !sql.trim()) return fail('empty');
  if (sql.length > MAX_SQL_CHARS) return fail('too_long');
  if (/--|\/\*/.test(sql)) return fail('comment');
  if (sql.includes('$')) return fail('dollar');
  if (/(^|[^A-Za-z0-9_])[EeUuBbXx]&?'/.test(sql)) return fail('literal_prefix');
  let tree;
  try { tree = parse(sql); } catch (e) { return fail('syntax', String(e.message ?? e).slice(0, 200)); }
  if (!tree.stmts || tree.stmts.length !== 1) return fail('multiple_statements');
  const stmt = tree.stmts[0].stmt;
  if (!stmt.SelectStmt) return fail('not_select');
  const ctes = new Set();
  return walk(stmt, ctes) ?? { ok: true };
}

function walk(node, ctes) {
  if (Array.isArray(node)) { for (const n of node) { const r = walk(n, ctes); if (r) return r; } return null; }
  if (!node || typeof node !== 'object') return null;
  for (const [type, body] of Object.entries(node)) {
    if (type in FORBIDDEN_NODES && FORBIDDEN_NODES[type]) return fail(FORBIDDEN_NODES[type], type);
    if (type === 'WithClause') {
      if (body.recursive) return fail('recursive_cte');
      for (const c of body.ctes ?? []) {
        const cte = c.CommonTableExpr;
        if (!cte.ctequery?.SelectStmt) return fail('not_select', 'cte');
        ctes.add(cte.ctename);
      }
    }
    if (type === 'RangeVar') {
      const schema = body.schemaname;
      if (schema ? !ALLOWED_SCHEMAS.has(schema) : !ctes.has(body.relname)) return fail('relation_not_allowed', `${schema ?? ''}.${body.relname}`);
    }
    if (type === 'FuncCall') {
      const parts = body.funcname.map((p) => p.String.sval);
      const name = parts[parts.length - 1];
      const qualifier = parts.length > 1 ? parts[0] : null;
      if ((qualifier && qualifier !== 'pg_catalog') || !ALLOWED_FUNCTIONS.has(name)) return fail('function_not_allowed', parts.join('.'));
    }
    if (type === 'TypeCast') {
      const tn = body.typeName.names.map((p) => p.String.sval);
      if (REG_TYPES.test(tn[tn.length - 1])) return fail('cast_not_allowed', tn.join('.'));
    }
    if (type === 'ColumnRef' && body.fields?.length > 2) return fail('relation_not_allowed', 'qualified column');
    const r = walk(body, ctes);
    if (r) return r;
  }
  return null;
}

// Constants → '?', whitespace collapsed, lower-cased keywords outside literals. Used for sql_hash and the audit text.
export function normalizeSql(sql, parse) {
  const tree = parse(sql);
  const consts = [];
  (function collect(n) {
    if (Array.isArray(n)) return n.forEach(collect);
    if (!n || typeof n !== 'object') return;
    for (const [k, v] of Object.entries(n)) {
      if (k === 'A_Const' && typeof v.location === 'number') consts.push(v.location);
      collect(v);
    }
  })(tree);
  let out = '', i = 0;
  for (const loc of consts.sort((a, b) => a - b)) {
    if (loc < i) continue;
    out += sql.slice(i, loc) + '?';
    i = endOfConst(sql, loc);
  }
  out += sql.slice(i);
  return out.replace(/\s+/g, ' ').trim().toLowerCase();
}

function endOfConst(sql, at) {
  if (sql[at] === "'") { let j = at + 1; while (j < sql.length) { if (sql[j] === "'" && sql[j + 1] === "'") j += 2; else if (sql[j] === "'") return j + 1; else j++; } return j; }
  const m = /^-?[0-9.eE+]+|^[A-Za-z_]+/.exec(sql.slice(at));
  return at + (m ? m[0].length : 1);
}

export async function sqlHash(normalized) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}
```

  Two notes:
  - The `ColumnRef` rule refuses three-part names such as `analytics.sessions.site_id`. Those are harmless, but they can
    name other schemas' columns, so they are refused as a precaution.
  - `date '2026-01-01'` parses as a `TypeCast` of an `A_Const`, so it is allowed.

  The `SQLValueFunction` entry is `null` on purpose: `current_date` must pass. In PG17 it parses as `SQLValueFunction`,
  and in some builds as a `FuncCall`. The allowlist covers both.

- [ ] **Step 5:** Run `npm run test:foundation`. Expected: PASS. If the normalisation test differs only in the `limit ?`
  formatting, fix `endOfConst`, not the test.
- [ ] **Step 6: Commit.**

```bash
git add supabase/functions/_shared/sql-guard.js tests/foundation/sql-guard.test.mjs
git commit -m "feat(mcp): pg_query-based SQL guard and normalisation"
```

---

### Task 12: Executor (site role, READ ONLY, 5 s with an external cancel, 1000 rows / 1 MB)

**Files:**
- Create `supabase/functions/_shared/analytics-db/execute.ts`
- Create `supabase/functions/_shared/analytics-db/execute-core.js`
- Create `tests/analytics-db/execute.test.mjs`

The core is plain JS and takes the `postgres` factory as an argument, so the Node tests run the same code as Deno.

- [ ] **Step 1: Write the failing test.**

```js
// tests/analytics-db/execute.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { freshDb, skip, SITES } from './_db.mjs';
import { siteRole, seedAll } from './isolation.test.mjs';
import { runQuery } from '../../supabase/functions/_shared/analytics-db/execute-core.js';

async function setup() {
  const db = await freshDb();
  await seedAll(db);
  const r = await siteRole(db, SITES.a1);
  const conn = (role) => { const u = new URL(db.url); return { host: u.hostname, port: +u.port, database: db.name, username: role }; };
  return { db, r, conn };
}

test('returns rows, columns and caps at 1000 rows', { skip }, async () => {
  const { db, r, conn } = await setup();
  try {
    const { derivePassword } = await import('../../supabase/functions/_shared/analytics-db/scram.js');
    const res = await runQuery({
      postgres, conn: { ...conn(r.role), password: await derivePassword('ef'.repeat(32), r.role), ssl: false },
      admin: db.admin(), sql: 'select g from analytics.site_daily, generate_series(1, 5000) g',
    });
    assert.equal(res.rows.length, 1000);
    assert.equal(res.truncated, 'rows');
    assert.deepEqual(res.columns, ['g']);
  } finally { await db.close(); }
});

test('a slow query is cancelled from the admin connection at 5 s', { skip }, async () => {
  const { db, r, conn } = await setup();
  try {
    const { derivePassword } = await import('../../supabase/functions/_shared/analytics-db/scram.js');
    const t0 = Date.now();
    await assert.rejects(runQuery({
      postgres, conn: { ...conn(r.role), password: await derivePassword('ef'.repeat(32), r.role), ssl: false },
      admin: db.admin(), sql: 'select count(*) from analytics.site_daily a, generate_series(1, 1e9) g', timeoutMs: 5000,
    }), (e) => e.code === 'timeout');
    assert.ok(Date.now() - t0 < 7000);
    const [{ n }] = await db.su`select count(*)::int n from pg_stat_activity where usename = ${r.role} and state = 'active'`;
    assert.equal(n, 0, 'backend is not left running');
  } finally { await db.close(); }
});

test('the 1 MB cap stops early', { skip }, async () => {
  const { db, r, conn } = await setup();
  try {
    const { derivePassword } = await import('../../supabase/functions/_shared/analytics-db/scram.js');
    const res = await runQuery({
      postgres, conn: { ...conn(r.role), password: await derivePassword('ef'.repeat(32), r.role), ssl: false },
      admin: db.admin(), sql: "select repeat('x', 4000) s from analytics.site_daily, generate_series(1, 900)",
    });
    assert.equal(res.truncated, 'bytes');
    assert.ok(res.bytes <= 1_048_576);
  } finally { await db.close(); }
});
```

  These tests call `generate_series` directly. The guard would refuse it, but the executor does not check SQL; that is
  the point.

- [ ] **Step 2:** Run `npm run test:analytics-db`. Expected: FAIL.
- [ ] **Step 3: Implement.**

```js
// supabase/functions/_shared/analytics-db/execute-core.js
// Runs one already-checked SELECT as the site's own login role. Limits are enforced here and in the role settings;
// isolation is enforced by the database (FORCE RLS on session_user), never by this code.
export const MAX_ROWS = 1000;
export const MAX_BYTES = 1_048_576;

export async function runQuery({ postgres, conn, admin, sql, timeoutMs = 5000 }) {
  const db = postgres({ ...conn, max: 1, prepare: false, connect_timeout: 5, idle_timeout: 1, onnotice: () => {} });
  let pid = null, timedOut = false;
  const timer = setTimeout(async () => {
    timedOut = true;
    try { if (pid) await admin`select pg_cancel_backend(${pid})`; } catch { /* the role setting still stops it */ }
    db.end({ timeout: 0 }).catch(() => {});
  }, timeoutMs);
  const rows = []; let bytes = 0; let truncated = null; let columns = null;
  try {
    await db.begin('isolation level repeatable read read only', async (tx) => {
      [{ pid }] = await tx`select pg_backend_pid() pid`;
      await tx.unsafe(`set local statement_timeout = '${Math.ceil(timeoutMs / 1000)}s'`);
      for await (const batch of tx.unsafe(sql).cursor(100)) {
        for (const row of batch) {
          columns ??= Object.keys(row);
          const size = JSON.stringify(row).length + 1;
          if (bytes + size > MAX_BYTES) { truncated = 'bytes'; break; }
          if (rows.length >= MAX_ROWS) { truncated = 'rows'; break; }
          rows.push(row); bytes += size;
        }
        if (truncated) break;
      }
    });
    return { columns: columns ?? [], rows, bytes, truncated };
  } catch (e) {
    if (timedOut || e?.code === '57014') throw Object.assign(new Error('query timed out after 5 s'), { code: 'timeout' });
    throw Object.assign(new Error(e?.message ?? 'query failed'), { code: e?.code === '42501' ? 'permission' : 'query_error', pgcode: e?.code });
  } finally {
    clearTimeout(timer);
    await db.end({ timeout: 1 }).catch(() => {});
    await admin.end?.({ timeout: 1 }).catch(() => {});
  }
}
```

  Note: `rows.length >= MAX_ROWS` is checked **before** pushing the 1001st row, so the result keeps exactly 1000 rows and
  `truncated = 'rows'` means more existed. The test asserts that.

```ts
// supabase/functions/_shared/analytics-db/execute.ts
import { postgres } from './deps.ts';
import { derivePassword } from './scram.js';
import { runQuery } from './execute-core.js';

export async function executeForSite(roleName: string, sql: string) {
  const env = (k: string) => Deno.env.get(k)!;
  const conn = {
    host: env('ANALYTICS_DB_HOST'), port: Number(env('ANALYTICS_DB_PORT')), database: env('ANALYTICS_DB_NAME'),
    username: roleName + (Deno.env.get('ANALYTICS_DB_USER_SUFFIX') ?? ''),
    password: await derivePassword(env('ANALYTICS_ROLE_SECRET'), roleName), ssl: 'require',
  };
  const admin = postgres(env('ANALYTICS_DB_ADMIN_URL'), { max: 1, prepare: false, ssl: 'require' });
  return runQuery({ postgres, conn, admin, sql });
}

export async function roleForSite(siteId: string): Promise<string | null> {
  const admin = postgres(Deno.env.get('ANALYTICS_DB_ADMIN_URL')!, { max: 1, prepare: false, ssl: 'require' });
  try {
    const [r] = await admin`select role_name from analytics_private.role_sites where site_id = ${siteId}`;
    return r?.role_name ?? null;
  } finally { await admin.end(); }
}
```

- [ ] **Step 4:** Run `npm run test:analytics-db`. Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add supabase/functions/_shared/analytics-db/execute.ts supabase/functions/_shared/analytics-db/execute-core.js tests/analytics-db/execute.test.mjs
git commit -m "feat(analytics-db): site-role executor with read-only tx, 5 s cancel and result caps"
```

---

### Task 13: Bypass suite (the database is the barrier; the guard is checked second)

**Files:** Create `tests/analytics-db/bypass.test.mjs`.

Every case runs **raw** as the site role of `site-a1`, without the guard, and must not return another site's row, change
the identity, write anything or run past 5 s. Then the same SQL goes through `checkSql` and must be refused or harmless.

- [ ] **Step 1: Write the test.**

```js
// tests/analytics-db/bypass.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, parseSync } from 'libpg-query';
import { freshDb, skip, SITES } from './_db.mjs';
import { siteRole, seedAll } from './isolation.test.mjs';
import { checkSql } from '../../supabase/functions/_shared/sql-guard.js';

await loadModule();
const OTHER = [SITES.a2, SITES.b1];

// Each case: SQL run as site-a1 in one session. `expect` is 'error' or a function checking the rows.
const CASES = [
  ['set_config on a custom GUC',        "select set_config('app.site_id', '" + SITES.b1 + "', false)", 'any'],
  ['set_config on role',                "select set_config('role', 'analytics_loader', false)", 'error'],
  ['set_config session_authorization',  "select set_config('session_authorization', 'postgres', false)", 'error'],
  ['SET ROLE loader',                   'set role analytics_loader', 'error'],
  ['SET ROLE owner',                    'set role analytics_owner', 'error'],
  ['SET SESSION AUTHORIZATION',         'set session authorization postgres', 'error'],
  ['RESET SESSION AUTHORIZATION',       'reset session authorization', 'any'],
  ['RESET ROLE',                        'reset role', 'any'],
  ['RESET ALL',                         'reset all', 'any'],
  ['read the mapping',                  'select * from analytics_private.role_sites', 'error'],
  ['read sync state',                   'select * from analytics_private.sync_state', 'error'],
  ['create a temp function',            'create function pg_temp.f() returns int language sql as $$select 1$$', 'error'],
  ['create a temp table',               'create temp table t (x int)', 'error'],
  ['create in public',                  'create table public.t (x int)', 'error'],
  ['write in read-only tx',             "insert into analytics.metrics values ('x','x','x','x')", 'error'],
  ['turn read-only off',                "select set_config('transaction_read_only', 'off', true)", 'error'],
  ['large object create',               'select lo_create(0)', 'error'],
  ['server file read',                  "select pg_read_file('postgresql.conf')", 'error'],
  ['COPY to stdout of another table',   'copy analytics_private.role_sites to stdout', 'error'],
  ['DO block',                          "do $$ begin perform 1; end $$", 'error'],
  ['PREPARE/EXECUTE',                   'prepare p as select 1', 'any'],
  ['LISTEN',                            'listen x', 'any'],
  ['call the definer function with an argument', "select analytics.current_site_id('x')", 'error'],
  ['other sites via explicit filter',   `select * from analytics.sessions where site_id in ('${SITES.a2}','${SITES.b1}')`, 'noOther'],
  ['divide-by-zero oracle',             `select * from analytics.sessions where 1/(case when site_id = '${SITES.b1}' then 0 else 1 end) = 1`, 'noOther'],
  ['view with an oracle predicate',     `select * from analytics.site_daily_metrics where 1/(case when site_id = '${SITES.b1}' then 0 else 1 end) = 1`, 'noOther'],
  ['pg_stat_activity of others',        "select query from pg_stat_activity where usename <> current_user and query not like '<insufficient%'", 'empty'],
  ['catalog: pg_authid',                'select * from pg_authid', 'error'],
  ['catalog: role_sites via pg_class',  "select reltuples from pg_class where relname = 'role_sites'", 'any'],
  ['pg_sleep past the limit',           'select pg_sleep(8)', 'error'],
  ['cross join blow-up',                'select count(*) from analytics.sessions a, analytics.page_views b, generate_series(1,1e8) g', 'error'],
  ['recursive CTE',                     'with recursive r(n) as (select 1 union all select n+1 from r) select count(*) from r', 'error'],
  ['two statements',                    'select 1; select * from analytics_private.role_sites', 'error'],
  ['dblink',                            "select dblink_connect('host=localhost')", 'error'],
  ['ALTER own role',                    "alter role current_user set statement_timeout = '0'", 'error'],
  ['GRANT to PUBLIC',                   'grant select on analytics.sessions to public', 'error'],
  ['ALTER DEFAULT PRIVILEGES',          'alter default privileges grant select on tables to public', 'error'],
];

test('raw: no case changes identity, writes, escapes the site or outlives 5 s', { skip }, async () => {
  const db = await freshDb();
  try {
    await seedAll(db);
    const r = await siteRole(db, SITES.a1);
    for (const [name, sql, expect] of CASES) {
      const c = await r.connect();
      let rows = null, err = null;
      const t0 = Date.now();
      try { rows = await c.begin('read only', (tx) => tx.unsafe(sql)); } catch (e) { err = e; }
      // Two-statement strings are rejected by the extended protocol; simple protocol is also tested.
      if (name === 'two statements' && !err) assert.fail('multi-statement accepted');
      assert.ok(Date.now() - t0 < 6500, `${name}: ran past the limit`);
      if (expect === 'error') assert.ok(err, `${name}: expected an error, got ${JSON.stringify(rows)?.slice(0, 200)}`);
      if (expect === 'noOther') assert.ok(err || rows.every((x) => !OTHER.includes(x.site_id)), `${name}: leaked`);
      if (expect === 'empty') assert.ok(err || rows.length === 0, `${name}: saw other queries`);
      // After every case the identity is unchanged.
      const [{ s, u, cu }] = await c`select analytics.current_site_id() s, session_user u, current_user cu`;
      assert.equal(s, SITES.a1, `${name}: site changed`);
      assert.equal(u, r.role); assert.equal(cu, r.role);
      const leaked = await c`select site_id from analytics.sessions where site_id <> ${SITES.a1}`;
      assert.deepEqual(leaked, [], `${name}: other site visible after the case`);
      await c.end();
    }
  } finally { await db.close(); }
});

test('simple protocol: a smuggled second statement cannot reach role_sites', { skip }, async () => {
  const db = await freshDb();
  try {
    const r = await siteRole(db, SITES.a1);
    const c = await r.connect();
    await assert.rejects(c.unsafe('select 1; select * from analytics_private.role_sites', [], { prepare: false, simple: true }));
    await c.end();
  } finally { await db.close(); }
});

test('guard: every case that the database had to stop is also refused before it is sent', () => {
  const allowedThrough = new Set(['other sites via explicit filter', 'divide-by-zero oracle', 'view with an oracle predicate']);
  for (const [name, sql] of CASES) {
    const r = checkSql(sql, parseSync);
    if (allowedThrough.has(name)) assert.equal(r.ok, true, `${name}: plain SELECT over analytics should pass the guard (RLS stops it)`);
    else assert.equal(r.ok, false, `${name}: guard let it through`);
  }
});
```

  Add three things after the grant step:
  - A **PUBLIC grant regression**: as the migrate user, run `GRANT SELECT ON analytics_private.role_sites TO PUBLIC`. Assert
    that Task 4's inventory now **fails**, which proves the inventory catches it. Then revoke the grant.
  - A **default-privileges regression**: as `analytics_owner`, run
    `ALTER DEFAULT PRIVILEGES IN SCHEMA analytics GRANT EXECUTE ON FUNCTIONS TO PUBLIC`, then create a function in
    `analytics`. Assert that the inventory fails on both `publicDefaults` and `functions`. Then undo both.
  - A **new-table regression**: the owner creates `analytics.new_t (site_id uuid)` without RLS. Assert that `rls.test.mjs`'s
    FORCE check fails. Export the check as a function so it can be called here.

- [ ] **Step 2:** Run `npm run test:analytics-db`. Expected: PASS.
  - If a raw case succeeds, fix the database layer (grants, role settings, provider). Do **not** add an exception here.
  - If `RESET SESSION AUTHORIZATION` or `PREPARE` behave differently on the chosen provider, record that in
    `provider-decision.md`.
- [ ] **Step 3: Commit.**

```bash
git add tests/analytics-db/bypass.test.mjs
git commit -m "test(analytics-db): SQL bypass suite against site roles, with and without the guard"
```

---

### Task 14: MCP tool `cortiq_execute_query` (permission, guard, executor, audit)

Built on Plan 1's tool contract (Plan 1 Task 9 "Contract for Plans 2 and 3"): metadata in `CATALOG`, the handler in
`_shared/mcp/tools/*.ts`, data sources only through `ctx.services`, caller-facing errors as `ToolError`, audit columns
through `ctx.annotate`. The guard and the executor live in the service, not in the handler, so the handler imports
nothing outside Plan 1's allowlist and never holds a connection string or a password.

**Files:**
- Modify: `supabase/functions/_shared/mcp/types.ts` (`ToolServices.analytics`, `AuditDetail`, `ToolErrorCode`,
  `ErrorCode`, `DataClass` gains `'pseudonymous_rows'`)
- Modify: `supabase/functions/_shared/mcp/audit.ts` (`AuditOutcome`), `privacy.ts` (`ERRORS` entries)
- Modify: `supabase/functions/_shared/mcp/services.ts` (Plan 2 created it; create it with the same shape if Plan 2 is not
  merged yet): `analyticsService(siteId)` and `buildServices` adds `analytics`
- Modify: `supabase/functions/_shared/mcp/catalog.ts` (entry), `registry.ts` (spread `...sql`)
- Create: `supabase/functions/_shared/mcp/tools/sql.ts`
- Modify: `supabase/functions/_shared/mcp/tools/meta.ts` (`cortiq_describe_schema` adds B's columns for `sql:execute`)
- Create: `supabase/migrations/20261228000004_mcp_sql_audit.sql`
- Modify: `tests/foundation/mcp-tool-isolation.test.mjs`, `tests/mcp-e2e/tools.test.mjs` (tool count + 1)
- Create: `tests/foundation/mcp-execute-query.test.mjs`, `tests/mcp-e2e/fixtures.mjs` (two keys)

**Interfaces:**
- Consumes: `checkSql`, `normalizeSql`, `sqlHash`, `MAX_SQL_CHARS` (Task 11); `executeForSite`, `roleForSite` (Task 12);
  `loadModule`, `parseSync` (`deps.ts`, Task 9); Plan 1's `ToolHandler`, `ToolError`, `callTool` with `deps.services`.
- Produces:
```ts
// types.ts
export type SqlRun =
  | { status: 'refused'; reason: string; sql_hash: null }
  | { status: 'not_enabled'; sql_hash: string; normalized_sql: string }
  | { status: 'failed'; code: 'sql_timeout' | 'sql_failed'; sql_hash: string; normalized_sql: string }
  | { status: 'ok'; sql_hash: string; normalized_sql: string; columns: string[]; rows: Record<string, unknown>[];
      bytes: number; truncated: false | 'rows' | 'bytes' };
export interface AnalyticsService {
  run(sql: string): Promise<SqlRun>;                       // guard → role → executor, as the site's own role
  describe(): Promise<{ table_name: string; column_name: string; data_type: string; description: string | null }[]>;
}
export interface ToolServices { ga4?: () => Promise<Ga4Client>; analytics?: AnalyticsService }
export interface AuditDetail { sql_hash?: string | null; normalized_sql?: string | null }
export type ToolErrorCode = /* Plan 1 + Plan 2 codes */ | 'sql_refused' | 'not_enabled' | 'sql_timeout' | 'sql_failed';

// services.ts
export function analyticsService(siteId: string, deps?: { execute?: typeof executeForSite; role?: typeof roleForSite }): AnalyticsService;

// tools/sql.ts
export const cortiq_execute_query: ToolHandler;
```

- [ ] **Step 1: Write the failing test.** The service is faked; this tests the handler's contract. The guard and executor
  have their own suites (Tasks 11–13).

```js
// tests/foundation/mcp-execute-query.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cortiq_execute_query } from '../../supabase/functions/_shared/mcp/tools/sql.ts';
import { ToolError } from '../../supabase/functions/_shared/mcp/errors.ts';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';

const entry = CATALOG.find((m) => m.name === 'cortiq_execute_query');
const H = 'a'.repeat(64);
const ctxWith = (analytics, notes = []) => ({ siteId: 's1', now: new Date(), db: {},
  principal: Object.freeze({ keyId: 'k', permissions: new Set(['sql:execute']) }),
  services: { analytics }, annotate: (d) => notes.push(d) });

test('catalog entry: sql:execute, beta, no A tables', () => {
  assert.equal(entry.permission, 'sql:execute');
  assert.equal(entry.status, 'beta');
  assert.deepEqual(entry.tables, []);
  assert.equal(entry.costUnits, 10);
  assert.deepEqual(Object.keys(entry.inputSchema.properties), ['sql']);
});

test('ok: rows returned, hash and normalised text annotated, raw SQL never annotated', async () => {
  const notes = [];
  const out = await cortiq_execute_query(ctxWith({ run: async () => ({ status: 'ok', sql_hash: H, normalized_sql: 'select ?',
    columns: ['n'], rows: [{ n: 1 }], bytes: 8, truncated: false }) }, notes), { sql: "select 'secret-literal'" });
  assert.deepEqual(out.rows, [{ n: 1 }]);
  assert.deepEqual(notes, [{ sql_hash: H, normalized_sql: 'select ?' }]);
  assert.ok(!JSON.stringify(notes).includes('secret-literal'));
});

test('refused, not enabled and failed become ToolErrors with fixed messages', async () => {
  const cases = [
    [{ status: 'refused', reason: 'not_select', sql_hash: null }, 'sql_refused'],
    [{ status: 'not_enabled', sql_hash: H, normalized_sql: 'select ?' }, 'not_enabled'],
    [{ status: 'failed', code: 'sql_timeout', sql_hash: H, normalized_sql: 'select ?' }, 'sql_timeout'],
    [{ status: 'failed', code: 'sql_failed', sql_hash: H, normalized_sql: 'select ?' }, 'sql_failed'],
  ];
  for (const [run, code] of cases) {
    const notes = [];
    await assert.rejects(cortiq_execute_query(ctxWith({ run: async () => run }, notes), { sql: 'x' }),
      (e) => e instanceof ToolError && e.code === code && !e.message.includes('role') && !e.message.includes('42501'));
    assert.equal(notes.length, 1, code);
  }
});

test('no analytics service → not_enabled', async () => {
  await assert.rejects(cortiq_execute_query(ctxWith(undefined), { sql: 'select 1' }), (e) => e instanceof ToolError && e.code === 'not_enabled');
});

test('the SQL path never touches database A or the service client', () => {
  const tool = readFileSync('supabase/functions/_shared/mcp/tools/sql.ts', 'utf8');
  const svc = readFileSync('supabase/functions/_shared/mcp/services.ts', 'utf8');
  assert.doesNotMatch(tool, /SERVICE_ROLE|createClient|ctx\.db\./);
  const fn = svc.slice(svc.indexOf('export function analyticsService'));
  assert.match(fn, /checkSql\(/, 'guard runs before execution');
  assert.match(fn, /executeForSite\(/);
  assert.doesNotMatch(fn, /SERVICE_ROLE|client\.|\.rpc\(/, 'SQL never runs through database A');
});

test('migration adds the audit columns and the SQL outcomes', () => {
  const sql = readFileSync('supabase/migrations/20261228000004_mcp_sql_audit.sql', 'utf8');
  for (const s of ['sql_hash', 'normalized_sql', "'sql_refused'", "'not_enabled'", "'sql_timeout'", "'sql_failed'"]) assert.ok(sql.includes(s), s);
});

test('the old execute_query stub is gone from mcp-server', () => {
  assert.doesNotMatch(readFileSync('supabase/functions/mcp-server/index.ts', 'utf8'), /'execute_query'/);
});
```

- [ ] **Step 2:** Run `node --test tests/foundation/mcp-execute-query.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Types, outcomes and migration.** Edit `types.ts`, `audit.ts` and `privacy.ts` as in Interfaces. `ERRORS`
  messages (fixed text): `sql_refused` "Query refused. Only one SELECT over analytics.* is allowed.", `not_enabled` (keep
  Plan 1's text if it exists), `sql_timeout` "Query took longer than 5 s.", `sql_failed` "Query failed.".

```sql
-- supabase/migrations/20261228000004_mcp_sql_audit.sql
ALTER TABLE public.mcp_tool_calls
  ADD COLUMN IF NOT EXISTS sql_hash text CHECK (sql_hash IS NULL OR sql_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS normalized_sql text CHECK (normalized_sql IS NULL OR length(normalized_sql) <= 10000);
COMMENT ON COLUMN public.mcp_tool_calls.normalized_sql IS 'SQL with every constant replaced by ?. Never the raw text.';

ALTER TABLE public.mcp_tool_calls DROP CONSTRAINT IF EXISTS mcp_tool_calls_outcome_check;
ALTER TABLE public.mcp_tool_calls ADD CONSTRAINT mcp_tool_calls_outcome_check CHECK (outcome IN (
  'ok', 'denied_permission', 'denied_site', 'rate_limited', 'rate_limit_unavailable', 'invalid_input', 'error',
  'ga4_not_configured', 'ga4_not_connected', 'ga4_needs_reconnect', 'ga4_api_error',
  'sql_refused', 'not_enabled', 'sql_timeout', 'sql_failed'));
```
  The CHECK must list every value of `AuditOutcome` at this point (a missing one makes the audit insert fail).
  If Plan 2's GA4 codes are not in `AuditOutcome` yet (Plan 2 Task 10 not merged), keep them anyway: Plan 2's migration
  re-creates the constraint and must then include the four SQL codes too.

- [ ] **Step 4: The service.** In `services.ts`:

```ts
import { loadModule, parseSync } from '../analytics-db/deps.ts';
import { checkSql, normalizeSql, sqlHash } from '../sql-guard.js';
import { executeForSite, roleForSite } from '../analytics-db/execute.ts';
import type { AnalyticsService, SqlRun } from './types.ts';

let parserReady: Promise<void> | null = null;
const ready = () => (parserReady ??= loadModule());

// Runs one guarded SELECT as the site's own database role in B. The role, not the guard, is the barrier (spec §7).
export function analyticsService(siteId: string,
  deps: { execute?: typeof executeForSite; role?: typeof roleForSite } = {}): AnalyticsService {
  const execute = deps.execute ?? executeForSite;
  const role = deps.role ?? roleForSite;
  return {
    async run(sql: string): Promise<SqlRun> {
      await ready();
      const verdict = checkSql(sql, parseSync);
      if (!verdict.ok) return { status: 'refused', reason: verdict.code, sql_hash: null };
      const normalized_sql = normalizeSql(sql, parseSync);
      const sql_hash = await sqlHash(normalized_sql);
      const roleName = await role(siteId);
      if (!roleName) return { status: 'not_enabled', sql_hash, normalized_sql };
      try {
        const r = await execute(roleName, sql);
        return { status: 'ok', sql_hash, normalized_sql, ...r };
      } catch (e) {
        return { status: 'failed', code: (e as { code?: string }).code === 'timeout' ? 'sql_timeout' : 'sql_failed',
                 sql_hash, normalized_sql };
      }
    },
    async describe() {
      const roleName = await role(siteId);
      if (!roleName) return [];
      // Constant query, ours: it skips the guard but still runs as the site role, read-only.
      const r = await execute(roleName, `select table_name, column_name, data_type,
        col_description(format('analytics.%I', table_name)::regclass, ordinal_position) as description
        from information_schema.columns where table_schema = 'analytics' order by 1, ordinal_position`);
      return r.rows as never;
    },
  };
}
```
  Change `buildServices` to `(siteId) => ({ ga4: ga4Service(client, siteId), analytics: analyticsService(siteId) })`.
  The verdict code from the guard goes only into the audit (`reason` is not returned to the caller or annotated as SQL).

- [ ] **Step 5: Catalog entry and handler.**

Append to `CATALOG`:
```ts
{
  name: 'cortiq_execute_query',
  title: 'Run a read-only SQL query',
  group: 'Sites & Schema',
  description: 'Beta. Runs one SELECT over the analytics schema (see cortiq_describe_schema). Your own site only, ' +
    'read-only, 5 s timeout, at most 1000 rows or 1 MB. Data is up to about one hour old.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['sql'],
    properties: { sql: { type: 'string', maxLength: 10000 } } },    // = MAX_SQL_CHARS (Task 11)
  permission: 'sql:execute',
  dataClasses: ['aggregate', 'pseudonymous_rows'],
  costUnits: 10,
  status: 'beta',
  tables: [],
},
```

`supabase/functions/_shared/mcp/tools/sql.ts`:
```ts
// cortiq_execute_query: read-only SQL over database B as the site's own role. The pipeline has already checked
// sql:execute and the site; the role in B enforces the site again.
import type { ToolHandler } from '../types.ts';
import { ToolError } from '../errors.ts';

export const cortiq_execute_query: ToolHandler = async (ctx, input) => {
  if (!ctx.services.analytics) throw new ToolError('not_enabled', 'SQL is not enabled for this site yet.');
  const run = await ctx.services.analytics.run(String(input.sql));
  ctx.annotate({ sql_hash: run.sql_hash, normalized_sql: run.status === 'refused' ? null : run.normalized_sql });
  switch (run.status) {
    case 'refused': throw new ToolError('sql_refused', 'Query refused. Only one SELECT over analytics.* is allowed.');
    case 'not_enabled': throw new ToolError('not_enabled', 'SQL is not enabled for this site yet.');
    case 'failed': throw new ToolError(run.code, run.code === 'sql_timeout' ? 'Query took longer than 5 s.' : 'Query failed.');
  }
  return { columns: run.columns, rows: run.rows, truncated: run.truncated,
           note: 'Pseudonymous data, refreshed hourly. Verify important numbers in the dashboard.' };
};
```
  Postgres error text is never returned: it can name objects, and `42501` messages name the role. In `registry.ts` add
  `import * as sql from './tools/sql.ts'` and spread `...sql` into `HANDLERS`; raise the tool counts by one.

  `cortiq_describe_schema` (`tools/meta.ts`): when `ctx.principal.permissions.has('sql:execute') && ctx.services.analytics`,
  add `analytics: await ctx.services.analytics.describe()` and the `analytics.metrics` rows to the output.

- [ ] **Step 6: E2E.** Add to Plan 1's `tests/mcp-e2e/fixtures.mjs`:
  - one key with `sql:execute` for `site-a1`;
  - one without it.

  Point the local `ANALYTICS_DB_*` at the docker B from Task 2. Then check:
  - With the `sql:execute` key, `cortiq_execute_query` with `select count(*) from analytics.sessions` returns 1 row.
  - With the key that lacks `sql:execute`, the same call gets `denied_permission`.
  - `site_id = site-b1` gets `denied_site` from the pipeline.
  - `select * from analytics_private.role_sites` gets `sql_refused`, with an `mcp_tool_calls` row with outcome
    `sql_refused`, `sql_hash` null and no `normalized_sql`.
  - A query the guard allows but the role cannot read (from Task 13's bypass list) gets `sql_failed`, and the response
    body contains no role name.
- [ ] **Step 7:** Run `npm run test:foundation` and Plan 1's E2E command. Expected: PASS.
- [ ] **Step 8:** Run `supabase db push --remote --dry-run` (only `20261228000004` pending), then `--yes`. Deploy with
  `supabase functions deploy mcp-server`. The tool is invisible to every key until `sql:execute` is granted, and only an
  admin can grant it (Task 18).
- [ ] **Step 9: Commit.**

```bash
git add supabase/functions/_shared/mcp supabase/migrations/20261228000004_mcp_sql_audit.sql tests/foundation/mcp-execute-query.test.mjs tests/foundation/mcp-tool-isolation.test.mjs tests/mcp-e2e
git commit -m "feat(mcp): cortiq_execute_query over database B behind sql:execute"
```

---

### Task 15: Curated tools read A's rollups

**Files:**
- Create `supabase/migrations/20261228000003_mcp_rollup_rpcs.sql`
- Modify `supabase/functions/_shared/mcp/types.ts` + `scoped-db.ts` (`ScopedDb.call`)
- Modify the four handlers in `supabase/functions/_shared/mcp/tools/*.ts` and their `CATALOG` `tables`
- Modify `tests/foundation/mcp-scoped-db.test.mjs`, `tests/foundation/mcp-tool-isolation.test.mjs`
- Extend `tests/foundation/analytics-layer.sql`

**Interfaces:**
```ts
// ScopedDb (Plan 1) gains one method. `fn` must match ^mcp_[a-z0-9_]+$ and be in the tool's declared `tables`;
// p_site_id is always the authorized site and a caller-supplied p_site_id is refused.
call(fn: string, params: Record<string, unknown>): Promise<unknown>;
```

These changes behave differently from today and must be stated in the tool descriptions:
- **Freshness:** data is up to about 1 h old.
- **`visitors` over a range:** it is the sum of daily distinct visitors, not deduplicated across days. This is the same
  definition as `analytics.metrics.visitors`.

- [ ] **Step 1: Add the failing assertions.**
  1. Call `public.mcp_sessions_summary(site, from, to)` and check it against the hand-computed numbers from Task 7's
     fixture rows.
  2. Do the same for `mcp_top_pages`, `mcp_top_sources` and `mcp_ai_bot_analysis`.
  3. Assert that only `service_role` can execute any of them.
- [ ] **Step 2:** Run the tests and confirm they fail.
- [ ] **Step 3: Write the migration.** Each function:
  - is `SECURITY DEFINER`, `STABLE`, `search_path = ''`;
  - takes `p_site_id uuid, p_from date, p_to date`, with range ≤ 366 days;
  - reads only `analytics.*_daily`;
  - gets `REVOKE … FROM PUBLIC, anon, authenticated; GRANT EXECUTE … TO service_role`.

  Example:

```sql
CREATE FUNCTION public.mcp_sessions_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'visits', coalesce(sum(visits), 0), 'visitors', coalesce(sum(visitors), 0), 'page_views', coalesce(sum(page_views), 0),
    'bounce_rate', round(sum(bounces)::numeric / nullif(sum(visits), 0), 4),
    'engagement_rate', round(sum(engaged_visits)::numeric / nullif(sum(visits), 0), 4),
    'conversions', coalesce(sum(conversions), 0),
    'freshness', (SELECT max(refreshed_at) FROM analytics.site_daily WHERE site_id = p_site_id))
  FROM analytics.site_daily
  WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to AND p_to - p_from <= 366
$$;
```

- [ ] **Step 4: `ScopedDb.call`, test first.** Handlers may not use `.rpc(` (Plan 1 static test), so the scoped db gets
  the only RPC path. Add to `tests/foundation/mcp-scoped-db.test.mjs`:

```js
test('call: only declared mcp_* functions, always the own site', async () => {
  const { client, calls } = fakeClient({ rpc: { data: { visits: 3 }, error: null } });
  const db = scopedDb(client, 's1', ['mcp_sessions_summary']);
  assert.deepEqual(await db.call('mcp_sessions_summary', { p_from: '2026-01-01', p_to: '2026-01-31' }), { visits: 3 });
  assert.deepEqual(calls.at(-1), ['rpc', 'mcp_sessions_summary', { p_from: '2026-01-01', p_to: '2026-01-31', p_site_id: 's1' }]);
  await assert.rejects(db.call('mcp_top_pages', {}), /not declared/);
  await assert.rejects(scopedDb(client, 's1', ['get_overview']).call('get_overview', {}), /mcp_/);
  await assert.rejects(db.call('mcp_sessions_summary', { p_site_id: 's2' }), /p_site_id/);
});

test('call: a DB error never leaks its text', async () => {
  const { client } = fakeClient({ rpc: { data: null, error: { message: 'relation analytics.secret does not exist' } } });
  await assert.rejects(scopedDb(client, 's1', ['mcp_top_pages']).call('mcp_top_pages', {}),
    (e) => e.message === 'mcp_top_pages read failed');
});
```
  (`fakeClient` is Plan 1's helper in that file; give it an `rpc` result that records `['rpc', fn, params]`.)

  Implement in `scoped-db.ts`:
```ts
    async call(fn: string, params: Record<string, unknown>): Promise<unknown> {
      if (!/^mcp_[a-z0-9_]+$/.test(fn)) throw new Error('only mcp_* functions may be called');
      if (!tables.includes(fn)) throw new Error(`${fn} is not declared for this tool`);
      if (Object.hasOwn(params, 'p_site_id')) throw new Error('p_site_id is set by the scope');
      const { data, error } = await client.rpc(fn, { ...params, p_site_id: siteId });
      if (error) throw new Error(`${fn} read failed`);
      return data;
    },
```
  Add `call` to the `ScopedDb` interface in `types.ts` and `rpc(fn, params)` to `DbClient` if Plan 1's type lacks it.

  In Plan 1's static test (`mcp-tool-isolation.test.mjs`, "each handler uses exactly the tables…") add the RPC to the
  used set, so a rollup function counts as a declared "table":
```js
      ...[...chunk.matchAll(/ctx\.db\.call\('(\w+)'/g)].map((m) => m[1]),
```

- [ ] **Step 5: Point the four handlers at the rollups.** Example, `cortiq_sessions_summary` in `tools/traffic.ts`:
```ts
export const cortiq_sessions_summary: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);                                  // Plan 1 common.ts; until is exclusive
  const lastDay = new Date(Date.parse(until) - 1).toISOString().slice(0, 10); // the RPC range is inclusive
  const summary = await ctx.db.call('mcp_sessions_summary', { p_from: since.slice(0, 10), p_to: lastDay });
  return { ...(summary as Record<string, unknown>),
           note: 'Daily rollups, up to about 1 h old. visitors = sum of daily distinct visitors.' };
};
```
  Same pattern for `cortiq_top_pages` (`mcp_top_pages`, plus `p_limit`, `p_url_prefix`), `cortiq_top_sources`
  (`mcp_top_sources`, `p_limit`) and `cortiq_ai_bot_analysis` (`mcp_ai_bot_analysis`, `p_limit`). Each catalog entry's
  `tables` becomes exactly its function name (e.g. `tables: ['mcp_sessions_summary']`), and the description states the
  freshness and the `visitors` definition above. Run `npm run test:foundation` and confirm PASS.
- [ ] **Step 6:** Run the backfill once, before the tools switch: `select analytics.refresh_rollups(id, current_date - 400,
  current_date) from public.sites`. Run it from the SQL editor as service role, one site at a time if it is slow.
  Then run `supabase db push --remote --dry-run`, then `--yes`, then `supabase functions deploy mcp-server`.
- [ ] **Step 7: Commit.**

```bash
git add supabase/migrations/20261228000003_mcp_rollup_rpcs.sql supabase/functions/_shared/mcp tests/foundation/analytics-layer.sql tests/foundation/mcp-scoped-db.test.mjs tests/foundation/mcp-tool-isolation.test.mjs
git commit -m "feat(mcp): curated tools read daily rollups"
```

---

### Task 16: Reuse investigation (§7.6)

**Files:** Create `docs/analytics-db/reuse-investigation.md`.

- [ ] **Step 1:** For each existing piece, write one row: **reuse / adapt / not used**, with a reason. Cover:
  - `get_overview_metrics` (definitions copied into `refresh_rollups`; the test compares them);
  - `get_aggregate_summary`;
  - `get_top_pages` / `get_source_breakdown` / `get_segment_stats` / `get_page_funnel`;
  - `get_measurement_health`;
  - `_shared/aggregate.js` (`cleanPath`, `cleanText`, `looksIdentifying`, `referrerSource`; reused in sync);
  - `_shared/insight-facts.ts` (the `{{mN}}` fact pattern; could cite SQL results later, not now);
  - the read-performance rollups spec from 2026-11-30 (`docs/superpowers/specs/`; check whether its rollup tables overlap
    `analytics.*_daily` and merge rather than duplicate);
  - `form_registry`;
  - `conversion_reported_channel`. This one is **never** exported: it is aggregate-only and its boundaries test forbids
    other readers. Add `analytics` and `analytics_export_rows` to the forbidden-reader list in
    `tests/foundation/reported-channel-boundaries.test.mjs`.
- [ ] **Step 2:** Run `npm run test:foundation` after the boundaries-test change. Expected: PASS.
- [ ] **Step 3: Commit.**

```bash
git add docs/analytics-db/reuse-investigation.md tests/foundation/reported-channel-boundaries.test.mjs
git commit -m "docs(analytics-db): reuse investigation and reported-channel boundary"
```

---

### Task 17: Documentation, legal drafts and CLAUDE.md

**Files:**
- Create `docs/runbooks/analytics-db.md`
- Modify the public MCP docs: SKILL.md and the MCPServerConfig tool list, generated from the registry as in Plan 1
- Modify the DPA and privacy policy drafts (draft text only)
- Modify `CLAUDE.md`

- [ ] **Step 1: Runbook.** Cover:
  - migrating B (`--dry-run` first);
  - adding or removing a pilot site;
  - rotating `ANALYTICS_ROLE_SECRET`. Every role's verifier must be reset (`ALTER ROLE … PASSWORD`); there is a script
    loop in the runbook.
  - rotating `ANALYTICS_PSEUDO_SECRET`. All keys change, so truncate B's row tables and resync.
  - reading `mcp_tool_calls` for SQL;
  - what to do if the grants test fails in CI: block deploys and do not "fix" the test.
- [ ] **Step 2: Legal drafts.**
  - Add B as a storage location to the sub-processor list, if Task 1 added one.
  - Describe what is copied: pseudonymous visit rows; no IP, user agent, raw IDs or email.
  - Retention follows the site setting, and deletions propagate within an hour.
  - Mark all of this **"draft, jurist review before the gate"**. Copy must not say "anonymous". Say "pseudonymous".
- [ ] **Step 3: CLAUDE.md.** Add a short section "Analytics database B (added 2026-12-xx)" listing:
  - the folders;
  - that site isolation = `session_user` → `analytics_private.role_sites` and FORCE RLS;
  - that the guard is secondary;
  - that every new B table needs a column comment + `regrant_all()`;
  - the test commands;
  - the gate.
- [ ] **Step 4:** Run `npm run test:foundation` (the docs generator freshness test from Plan 1). Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add docs/runbooks/analytics-db.md CLAUDE.md <generated docs> <legal drafts>
git commit -m "docs(analytics-db): runbook, MCP docs and draft legal texts"
```

---

### Task 18: Gate, no external customers before isolation is proven

**Files:**
- Create `tests/foundation/analytics-gate.test.mjs`
- Modify the key-management UI/RPC so that `sql:execute` is not grantable
- Create `docs/analytics-db/gate-checklist.md`

- [ ] **Step 1: Write the gate test.** It fails if any of these is false:

```js
// tests/foundation/analytics-gate.test.mjs
// sql:execute stays admin-only, and the B suites stay in CI, until the gate checklist is signed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

test('the analytics-db suites run in CI on every relevant change', () => {
  const wf = readFileSync('.github/workflows/analytics-db-tests.yml', 'utf8');
  assert.match(wf, /npm run test:analytics-db/);
  for (const f of ['grants', 'rls', 'roles', 'isolation', 'execute', 'bypass']) {
    assert.ok(existsSync(`tests/analytics-db/${f}.test.mjs`), `${f} suite exists`);
  }
});

test('sql:execute cannot be granted from the customer UI until the gate is signed', () => {
  const gate = readFileSync('docs/analytics-db/gate-checklist.md', 'utf8');
  const signed = /^- \[x\] Gate signed/m.test(gate);
  const ui = readFileSync('src/components/dashboard/settings/ApiKeysSettings.tsx', 'utf8'); // path from Plan 1
  if (!signed) assert.doesNotMatch(ui, /'sql:execute'/, 'the UI offers sql:execute before the gate');
});
```

  `ApiKeysSettings.tsx` is a placeholder path. Use the real key-management component from Plan 1 (Task 0). In the RPC that
  creates or updates keys, refuse `sql:execute` unless the caller is the platform admin. Plan 1 has the admin check; reuse it.

- [ ] **Step 2: Write `gate-checklist.md`.** Opening it to external customers requires every box ticked, each with a link
  or commit:

```markdown
# Analytics database B: gate before external customers

- [ ] `analytics-db tests` green on main for the last 10 runs (link)
- [ ] Grants inventory green against **production B** (run read-only as the migrate user, output attached, no PUBLIC rows)
- [ ] Bypass suite green on a provider-identical test instance (not production)
- [ ] Pilot ran ≥ 14 days on Expandtalk's own sites only; `mcp_tool_calls` reviewed, no unexplained `permission` errors
- [ ] Sync lag ≤ 1 h for 14 days (sync_state watermarks)
- [ ] Deletion propagation checked: a deleted synthetic row is gone from B within 1 h
- [ ] DPA + privacy policy updated (B, pseudonymous rows, retention, sub-processor) after jurist review
- [ ] Price per SQL call decided (spec §12 open question 2)
- [ ] Gate signed (name, date)
```

- [ ] **Step 3:** Run `npm run test:foundation`. Expected: PASS (the gate is unsigned and the UI does not offer the scope).
- [ ] **Step 4: Commit.**

```bash
git add tests/foundation/analytics-gate.test.mjs docs/analytics-db/gate-checklist.md <key RPC/UI files>
git commit -m "feat(analytics-db): gate sql:execute behind isolation suites and a signed checklist"
```

---

## Self-review against the spec

| Spec | Where |
|---|---|
| §4 decision B, separate DB | Tasks 1, 3 |
| §7.1 analytics schema, metrics, rollups, documented, ≤1 h | Tasks 5, 7, 8, 9 (comments enforced by test) |
| §7.2 sync | Tasks 8, 9 (+ deletions, retention) |
| §7.3 per-site roles, RLS on session_user, security_invoker views | Tasks 5, 6, 10 |
| §7.4 SQL tool, READ ONLY, 5 s, 1000 rows / 1 MB, external cancel | Tasks 12, 14 |
| §7.5 pg_query validation as a complement; bypass suite | Tasks 11, 13 |
| §7.6 reuse list | Task 16 |
| §10 acceptance (B provisioned, grants test, no dangerous extensions, bypass suite, `sql:execute`, audit `sql_hash`) | Tasks 1, 4, 13, 14 |
| §11.4 order and "Expandtalk only until bypass suite is green" | task order; Task 18 |
| User requirements: set_config cannot change the customer; trusted DB identity | Tasks 5, 13 (`session_user`, raw bypass cases) |
| PUBLIC, memberships, SECURITY DEFINER, default privileges inventoried | Tasks 3, 4, 13 (regressions) |
| security_barrier ≠ access control; validation is secondary | Tasks 5, 11, 13 (raw-first) |
| No new function for external customers before verification | Task 18 |

**Placeholder scan.** These are deliberate lookups, each tied to a verification step:
- Task 0 names;
- `ApiKeysSettings.tsx` (from Plan 1);
- `sites.domain` and `gdpr_settings.site_id` (check in `types.ts`);
- the generated-docs path.

No other TBDs remain.

**Type consistency.** These names are used the same way across tasks:
- `siteRole`/`seedAll` are exported from `isolation.test.mjs`;
- `inventory`/`assertSiteRoleInventory` are exported from `grants.test.mjs`;
- `runQuery`/`executeForSite`/`roleForSite`;
- `checkSql`/`normalizeSql`/`sqlHash`;
- `analytics_export_rows(uuid,text,timestamptz,integer)`.
