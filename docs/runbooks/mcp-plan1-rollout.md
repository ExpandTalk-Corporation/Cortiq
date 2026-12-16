# MCP Plan 1 rollout

Shared production database: other apps use it. Every step is reversible except where noted.

1. **Green suite on main.** `foundation-tests` and `mcp-local-stack` both green on the merge commit.
2. **Permission pre-check** (read-only, SQL editor):
   `select p, count(*) from api_keys, unnest(permissions) p group by p;`
   Every value must be `read`, `analytics:read` or `ga4:read`, or `api_keys_permissions_known` fails the push.
   Anything else: stop and decide with the owner per key.
   That query covers existing rows only; the `api_keys_permissions_known` CHECK also binds every future write. Also
   search the other apps that share this database (the SentriSK repo, and any other app with this project's keys)
   for code that inserts into `api_keys` or updates its `permissions`, e.g.
   `git grep -nE "api_keys|permissions" -- '*.ts' '*.tsx' '*.sql'`, and confirm each write uses only the three values
   above. Anything else: stop; that app would start failing on its next write after the push.
3. **Grant and membership inventory before:** run `scripts/mcp-test/inventory-grants.sql` against prod (read-only),
   save the output outside the repo. Its `== roles and memberships` section already lists, for every role, the
   groups it belongs to — read it for any extra members of `anon`, `authenticated`, `service_role`,
   `pg_read_all_data` or `pg_write_all_data` beyond what main already expects; no separate query is needed.
4. **Dry run:** `supabase db push --remote --dry-run` — exactly `20261224000001`–`20261224000004` pending.
5. **Push:** `supabase db push --remote --yes`.
6. **Grant and membership inventory after:** run the same script; diff both sections against step 3. Expected
   changes only on `validate_api_key`, `log_api_usage`, `consume_rate_limit`, `get_mcp_recent_calls`,
   `mcp_retention`, `mcp_rate_buckets`, `mcp_tool_calls`, `create_api_key`, and the `api_keys` table grants for
   `authenticated` (INSERT revoked, UPDATE only on `(name, is_active)`, TRUNCATE/REFERENCES/TRIGGER revoked). No
   new role memberships anywhere else.
7. **Secret, then functions, then the dashboard — in that order. Do steps 5–7 in one sitting: dashboard key creation
   is down from the push in step 5 until the new dist is live in step 7.3.** Migration `20261224000004` revokes
   `authenticated`'s direct INSERT on `api_keys`; the dashboard dist up to this point inserts into `api_keys`
   straight from the browser and breaks the moment that revoke lands, so the old dist must never be left running
   against the new schema. The new dist calls `create_api_key` instead, so it has to ship in the same window:
   1. `supabase secrets set MCP_SITE_ALLOWLIST=<Expandtalk site ids, comma-separated>`. Only explicit site ids
      allow; unset or empty = nobody, including Expandtalk. There is no wildcard: `*` is ignored.
   2. `supabase functions deploy mcp-server public-api`.
   3. `npm run build` and FTP the dist (owner uploads).
8. **Shared callers still work:** call `sentrisk-api` once with its key (it uses `validate_api_key` and
   `log_api_usage`); expect 200.
9. **Smoke:** with an Expandtalk key: `tools/list` (22 tools), one `tools/call`, a call with another `site_id`
   (`-32005`), create a key in the dashboard (exercises `create_api_key`, the only write path left now that direct
   INSERT is revoked), then `select * from mcp_tool_calls order by created_at desc limit 5` shows the rows.
10. **Opening for external customers** = widening `MCP_SITE_ALLOWLIST` with the customer's site ids (explicit ids
    only; removing the variable shuts MCP off for everyone, including Expandtalk). Separate decision by the owner,
    after the suite has stayed green and the inventory diff is reviewed. Not part of this rollout. These follow-ups
    must be merged and deployed before the first external site id is added:
    - **M2:** calls that are never charged still write. Charge 1 unit before tool lookup and authorize, and write
      at most one `rate_limited` audit row per key and window.
    - **M8:** `public-api` still returns raw `referrer_url`, `session_id` and `element_selector` and logs the raw
      `x-forwarded-for`. Route them through `privacy.ts` (path only, no selector, referrer hostname only) and stop
      logging the raw IP.
    - **M10:** `readAll` defaults to 100,000 rows. Give every handler an explicit `max`, as `cortiq_heatmap_grid` does.

    Fixed on branch `fix/mcp-external-gates` (not deployed yet): M2 = charge 1 unit first, then the rest after
    authorize; migration `20261229000001` (trigger + unique index) keeps one `rate_limited` row per key and UTC hour.
    M8 = public-api drops `session_id`/`element_selector`, returns paths and referrer hostnames, logs no IP. M10 =
    `MAX_ROWS` (20,000) on every handler read and on `bySessions`; `read-all.test.mjs` fails on a call without a max.
    Deploy order: `supabase db push --remote` (20261229000001) **before** `supabase functions deploy mcp-server
    public-api` (the audit upsert names the new index), then the dist FTP (swagger.json).

Rollback: `supabase functions deploy mcp-server public-api` from the previous commit restores both functions (step
7.2 deployed both); the new tables and functions can stay (nothing else reads them). `validate_api_key` v2 keeps the old columns, so old callers work.
Rolling back migration `20261224000004` would restore `authenticated`'s direct INSERT/UPDATE on `api_keys` — do this
only together with reverting the dashboard dist to the pre-`create_api_key` build, or one side writes a way the
other no longer expects.

## Local test notes

`scripts/mcp-test/start-stack.sh start` rewrites the workdir's `supabase/migrations/` from the repo on every call
(its `assemble()` step), but that alone does not make a running stack re-apply them: calling `start` again while the
stack is already up reuses the existing `supabase_db_<project>` container and its data volume unchanged — verified
by comparing the db container's start time before and after a second `start` call with no `stop` in between; it did
not move. After editing a migration, `scripts/mcp-test/start-stack.sh stop` and then `start` again, so the fresh
workdir is actually applied to a fresh database; otherwise pgTAP and E2E results keep reflecting the old migration
content.
