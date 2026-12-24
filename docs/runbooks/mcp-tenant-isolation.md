# MCP and public API: one key, one site, enforced by Postgres

Built 2026-12-24 (plan `docs/superpowers/plans/2026-12-08-mcp-plan1b-tenant-isolation.md`).

- `mcp-server` and `public-api` read through a 60-second HS256 token per request (`_shared/mcp/mint.ts`), signed with the
  Edge secret `MCP_JWT_SECRET` and carrying the claim `cortiq_site`. The RESTRICTIVE policies `mcp_claim_*`
  (`20261231200049`) cut every read to that site and refuse every write. The service role is used only for the key lookup,
  rate limits and the audit log.
- **No secret = closed.** Without `MCP_JWT_SECRET` the tools answer `auth_unavailable` (503); they never fall back to the
  service role.

## Set or change the secret

1. Supabase Dashboard → Project Settings → JWT Keys → the legacy JWT secret.
2. `supabase secrets set MCP_JWT_SECRET=<value>` (no redeploy needed). Never paste it in a chat, an issue or a file.
3. Call a tool with a test key and check `mcp_tool_calls.outcome = 'ok'`; revoke the key.

Rotating the project's JWT secret breaks these reads until step 2 is done again.

## Adding a table or a function to a tool

- Table: add it to the list in a new migration that repeats the loop of `20261231200049`, or the tool can read other
  sites of the same owner. `tests/foundation/mcp-no-service-role-reads.test.mjs` and pgTAP `mcp_claim_isolation` cover it.
- RPC: only names in `_shared/mcp/rpcs.ts`. A SECURITY DEFINER function bypasses the policies, so it must compare
  `mcp_claim_site()` with its site argument itself, as `get_funnel_report` does.
