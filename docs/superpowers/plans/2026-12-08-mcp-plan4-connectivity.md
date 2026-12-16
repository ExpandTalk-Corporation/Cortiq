# MCP Plan 4 — Connectivity (OAuth 2.1, Streamable HTTP, public URL, onboarding)

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to carry this plan out task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

Status: plan, not started · 2026-12-08 · priority P1 · depends on Plan 1 (#237) and Plan 1b (minted-JWT isolation)

**Goal:** Any mainstream AI client (ChatGPT, Claude, Claude Code, Cursor, n8n) can connect to CortIQ with a few
clicks. Each connection is per client, bound to chosen sites and scopes, and separately revocable. API keys stay
for automation.

**Spec:** `docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md` (P1 Connectivity) and
`2026-12-06-mcp-architecture-design.md` (§4 threat model, §5.2 principal interface).

**Out of scope:** response contract and new tools (Plan 5), GA4 tools (Plan 2), SQL (Plan 3), write tools.

---

## 1. Sources (all checked 2026-12-08)

| Topic | Source |
|---|---|
| MCP versioning, current revision 2026-07-28 | https://modelcontextprotocol.io/specification/versioning |
| 2026-07-28 changelog (stateless, `server/discover`, DCR deprecated, `iss`) | https://modelcontextprotocol.io/specification/2026-07-28/changelog |
| Streamable HTTP 2026-07-28 | https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http |
| Version negotiation, dual-era servers | https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning |
| 2025-11-25 transport and changelog (CIMD added, sessions optional) | https://modelcontextprotocol.io/specification/2025-11-25/basic/transports |
| Tools (`structuredContent`, `outputSchema`, `isError`) | https://modelcontextprotocol.io/specification/2026-07-28/server/tools |
| Authorization (resource server, RFC 9728, RFC 8414/OIDC, RFC 8707) | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization |
| Authorization server discovery order | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery |
| Client registration priority (pre-registered → CIMD → DCR) | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration |
| PKCE S256, redirects, refresh rotation | https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations |
| Security best practices (confused deputy, token passthrough, SSRF) | https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices |
| RFC 9728 Protected Resource Metadata; RFC 8414 AS Metadata; RFC 7591 DCR; RFC 7636 PKCE; RFC 8707 Resource Indicators; RFC 9207 `iss` | IETF RFCs (stable) |
| Supabase OAuth server (beta, grants, scopes, consent UI) | https://supabase.com/docs/guides/auth/oauth-server/getting-started, …/oauth-flows, …/token-security, …/mcp-authentication |
| Supabase: `resource` ignored, `aud` fixed | https://github.com/supabase/auth/issues/2610, https://github.com/supabase/auth/pull/2894 (open) |
| Supabase: consent 400 for public client / `resource` / `offline_access` | https://github.com/supabase/auth/issues/2820 (open) |
| Supabase: CIMD request | https://github.com/supabase/auth/issues/2850 (open) |
| Supabase Edge Function limits (150 s idle, 2 s CPU) | https://supabase.com/docs/guides/functions/limits |
| Supabase BYO MCP on Edge Functions | https://supabase.com/docs/guides/ai-tools/byo-mcp |
| ChatGPT auth (CIMD preferred, `resource` → `aud`, no API keys) | https://developers.openai.com/plugins/build/auth |
| ChatGPT developer mode / plans | https://developers.openai.com/api/docs/guides/developer-mode; https://help.openai.com/en/articles/12584461 |
| ChatGPT `search`/`fetch` for deep research | https://developers.openai.com/api/docs/mcp |
| Claude connectors (transport, limits, auth, callback, egress IPs) | https://claude.com/docs/connectors/building; …/building/authentication |
| Claude custom connector plans | https://support.claude.com/en/articles/11175166 |
| Claude Code MCP | https://code.claude.com/docs/en/mcp |
| n8n MCP Client Tool | https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp |
| Cursor | Primary docs redirected off-domain on 2026-12-08; secondary only (unverified) |

Not verified: whether hosted Claude and ChatGPT already speak 2026-07-28; Cursor CIMD; n8n transports from a
primary source; Supabase OAuth revocation; whether a custom `aud` token still passes PostgREST.

## 2. Decisions

1. **Own thin authorization server, Supabase Auth for sign-in only.** Supabase's OAuth 2.1 server fails today on
   `resource`/public clients (#2820), ignores `resource` (#2610), has no CIMD and no custom scopes. CortIQ runs
   `mcp-oauth` (Edge Function) as issuer. The user signs in to the dashboard as today; the consent page is a
   dashboard route. Re-evaluate Supabase native when #2820, #2894 and #2850 are closed.
2. **Opaque access tokens**, not JWTs: 32-byte random, stored SHA-256 like API keys, TTL 1 h; refresh tokens
   rotated on every use with reuse detection (reuse revokes the grant). Revocation is immediate (row lookup per
   call, same as API keys). No JWT signing key to manage for clients; the internal DB JWT of Plan 1b is separate
   (per-hop audience binding, so no token passthrough).
3. **One principal model.** `authenticate()` (`_shared/mcp/principal.ts`) accepts an API key or an OAuth access
   token and returns the same `Principal { kind: 'api_key'|'oauth_grant', id, ownerId, siteIds, permissions }`.
   Everything downstream (authorize, rate limit, audit, minted JWT) is unchanged.
4. **Scopes = permissions:** `analytics:read`, `ga4:read` (only offered when GA4 is connected for a chosen site),
   later `sql:execute` (hidden until Plan 3's gate). `scopes_supported` lists only these; no `offline_access`
   advertised unless a client needs it (ChatGPT needs it for refresh: advertise it, map it to "issue refresh token").
5. **Multi-site grants:** the consent page lets the user pick one or more of their own sites. Tools take an optional
   `site` argument that must be in `principal.siteIds`; with one site it defaults. Each call still mints a
   single-site DB JWT.
6. **Dual-era transport:** legacy (`initialize`, protocol 2025-03-26/2025-06-18/2025-11-25) and modern 2026-07-28
   (per-request `_meta`, `server/discover`) on the same endpoint. JSON responses only, 405 on GET/DELETE.
7. **Registration:** CIMD (preferred by ChatGPT and Claude) and DCR (Cursor and older clients; deprecated but kept)
   and pre-registered clients. DCR-registered clients are untrusted: consent always shows "unverified client" and the
   redirect host.

## 3. Public URL under cortiq.se

Constraints: cortiq.se is Loopia static hosting (FTP, `.htaccess`), no server code. Claude requires the PRM
`resource` to equal the URL the user enters and uses only the first `authorization_servers` entry. An RFC 8414 issuer
with a path serves metadata at `https://host/.well-known/oauth-authorization-server/<path>`, i.e. at the host root,
which on `<ref>.supabase.co` belongs to Supabase, not to us. The OIDC fallback `<issuer>/.well-known/openid-configuration`
is reachable under a function path, but older clients do not try it.

| Option | MCP URL | Works with | Cost / risk | Verdict |
|---|---|---|---|---|
| A. Function URL directly | `https://<ref>.supabase.co/functions/v1/mcp-server` | API-key clients today; OAuth only for clients that try the OIDC path fallback | None; exposes project ref; not branded | **Interim** for API-key clients |
| B. `.htaccess` redirect `cortiq.se/mcp` → function URL | `https://cortiq.se/mcp` | Unreliable: POST redirects and `resource` equality break | — | Reject |
| C. `.htaccess` reverse proxy (`[P]`) on Loopia | `https://cortiq.se/mcp` | Only if Loopia allows `mod_proxy` (shared hosting usually does not) | Verify with Loopia; adds Loopia to the request path | Check, do not plan on it |
| D. `mcp.cortiq.se` CNAME → small reverse proxy we control (e.g. Cloudflare Worker on a Cloudflare-managed subdomain, or a container in the EU) | `https://mcp.cortiq.se/` | All clients; issuer `https://mcp.cortiq.se` serves its own well-knowns at the root | New sub-processor/DPA entry; one more hop (latency, ~ms); proxy must not log bodies or tokens | **Recommended** |
| E. Supabase custom domain add-on on the project | `https://api.cortiq.se/functions/v1/mcp-server` | All clients if well-knowns can be routed | Applies to the whole shared project (other apps); root well-knowns still Supabase's | Reject |

Static files that **can** live on cortiq.se: a human page `/mcp/` (onboarding docs, linked from the dashboard), the
existing `/.well-known/mcp/server-card.json`. The PRM and AS metadata live on `mcp.cortiq.se`.

## 4. Tasks

### Task 0 — Prerequisites check
- [ ] Plan 1 (#237) merged and deployed internally; Plan 1b (minted JWT) merged; its isolation suite green.
- [ ] Decide §3 option D provider; record in `docs/security/` and the DPA sub-processor list (jurist review).
- [ ] Re-check the Supabase issues (#2820, #2894, #2850) and the MCP revision; update §1 dates.

### Task 1 — Dual-era Streamable HTTP in `mcp-server`
- [ ] `_shared/mcp/transport.ts`: parse one JSON-RPC message per POST (no batches → -32600). Notifications → 202.
- [ ] Legacy path: `initialize` negotiates the highest supported of `2025-11-25`, `2025-06-18`, `2025-03-26`;
      missing `MCP-Protocol-Version` header treated as 2025-03-26; no session id issued.
- [ ] Modern path (2026-07-28): `_meta['io.modelcontextprotocol/protocolVersion']` required; header must match
      (else 400 / -32020); unsupported → 400 / -32022 listing supported versions; `Mcp-Method`/`Mcp-Name` checked
      against the body; `server/discover` implemented; `resultType` on results; `ping` only on legacy.
- [ ] Origin allowlist (403 otherwise): no Origin (server-to-server) allowed; browser origins only from a list.
- [ ] GET/DELETE → 405. Every handler has a deadline (default 25 s, hard 60 s) far below the 150 s idle timeout.
- [ ] Tests: conformance table per version (fixtures), header mismatch, batch rejection, Origin, deadline.

### Task 2 — Grants schema (new schema `mcp_auth`, not `public`)
- [ ] `mcp_auth.clients` (client_id, kind `cimd|dcr|preregistered`, metadata JSON, redirect_uris, application_type,
      verified bool, created_at, last_seen_at). CIMD rows are a cache with a TTL.
- [ ] `mcp_auth.grants` (id, user_id, client_id, site_ids uuid[], scopes text[], created_at, last_used_at,
      revoked_at, revoked_reason). One active grant per (user, client).
- [ ] `mcp_auth.codes` (hash, grant draft, code_challenge, redirect_uri, resource, expires_at 10 min, used_at).
- [ ] `mcp_auth.tokens` (hash, grant_id, kind `access|refresh`, family_id, expires_at, used_at).
- [ ] RLS on; no grants to anon/authenticated/PUBLIC; `ALTER DEFAULT PRIVILEGES` revoke for the schema; owner reads via
      SECURITY DEFINER RPCs `list_my_mcp_connections()`, `revoke_my_mcp_connection(id)` with explicit owner check.
- [ ] Site ownership re-checked at token use (site deleted or ownership changed → grant narrowed or revoked).
- [ ] Retention: codes 1 day, tokens 30 days after expiry, revoked grants 400 days (audit).
- [ ] pgTAP: grants inventory (nothing reachable by anon/authenticated), RPC owner checks.

### Task 3 — `mcp-oauth` authorization server (Edge Function)
- [ ] Metadata: `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` (same document;
      `issuer` = `https://mcp.cortiq.se`), `code_challenge_methods_supported: ["S256"]`,
      `client_id_metadata_document_supported: true`, `token_endpoint_auth_methods_supported: ["none", "client_secret_basic"]`,
      `registration_endpoint`, `revocation_endpoint`, `scopes_supported`, `authorization_response_iss_parameter_supported: true`.
- [ ] `/authorize`: validate client (CIMD fetch or registered), exact redirect match (HTTPS or loopback any port),
      `response_type=code`, S256 only, `resource` must equal the canonical MCP URL, `state` passed through; redirect
      to the dashboard consent route with a signed, single-use request handle (reuse `signState`, 10 min).
- [ ] CIMD fetch: HTTPS only, no redirects to private ranges, DNS-resolved IP checked against private/link-local/
      metadata ranges (reuse the SSRF guard from `_shared/uptime.ts`), 5 KB cap, 3 s timeout, `client_id` must equal
      the document URL, cache with TTL.
- [ ] `/register` (RFC 7591): `application_type` required, redirect URIs validated, rate-limited per IP hash,
      client marked unverified.
- [ ] `/token`: `authorization_code` (code single-use, PKCE verify, `resource` match, redirect match) and
      `refresh_token` (rotation, reuse detection → revoke family and grant). Form-urlencoded; errors per RFC 6749
      (`invalid_grant` etc.). Response includes `iss`. Must answer well under 10 s (Claude's budget).
- [ ] `/revoke` (RFC 7009).
- [ ] Never log tokens, codes, verifiers or full redirect URIs; audit rows hold ids and outcomes only.

### Task 4 — Resource server side in `mcp-server`
- [ ] `/.well-known/oauth-protected-resource` on `mcp.cortiq.se`: `resource` = canonical MCP URL,
      `authorization_servers: ["https://mcp.cortiq.se"]`, `scopes_supported`, `bearer_methods_supported: ["header"]`.
- [ ] 401 with `WWW-Authenticate: Bearer resource_metadata="…", scope="analytics:read"` when no or invalid token.
- [ ] 403 `insufficient_scope` with the required scope for step-up (e.g. `ga4:read`).
- [ ] `authenticate()` extended: `cq_` prefix → API key path; else OAuth token lookup (hash, not expired, grant not
      revoked, audience = this resource). Tokens in query strings rejected.
- [ ] `tools/list` filtered by the principal's scopes (allowed by the spec; not per connection).

### Task 5 — Consent and connections UI (dashboard)
- [ ] Route `/oauth/consent`: shows client name, logo only for verified CIMD clients, redirect host, "unverified
      client" for DCR, requested scopes in plain words, site picker (owner's sites only), Approve/Deny. CSRF token,
      `frame-ancestors 'none'` (CSP in `public/.htaccess`), no auto-approve.
- [ ] Settings → MCP → "Connected AI clients": list grants (client, sites, scopes, created, last used), revoke per
      client. API keys stay in their own section, labelled "for automation (n8n, scripts, CI)".

### Task 6 — Public URL (§3 option D)
- [ ] Proxy on `mcp.cortiq.se`: forwards `/`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`,
      `/.well-known/openid-configuration`, `/authorize`, `/token`, `/register`, `/revoke` to the two functions; passes
      `Authorization`, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, `Origin`; strips cookies; no body logging;
      HSTS. CNAME at Loopia DNS.
- [ ] `cortiq.se/mcp/` static onboarding page; `connect-src` in CSP only if the page calls the endpoint (it should not).

### Task 7 — Onboarding with a working connection test
- [ ] Per-client instructions generated from one config: ChatGPT (developer mode → add connector → URL, OAuth),
      Claude (Settings → Connectors → add custom connector → URL), Claude Code (`claude mcp add --transport http cortiq https://mcp.cortiq.se/`),
      Cursor (`mcp.json` `url`), n8n (MCP Client Tool, Bearer API key).
- [ ] Tool `cortiq_connection_test` (no data, cost 0 after the M2 charge rules): returns principal kind, client name,
      granted sites and scopes, server version.
- [ ] Dashboard "Test connection" panel: after connecting, waits for the first authenticated call from that grant or
      key (`mcp_tool_calls`) and shows "Connected: <client>, <n> sites, last call <time>"; times out with the
      three most common causes (wrong URL, expired consent, scope missing).

### Task 8 — Optional: ChatGPT deep research
- [ ] `search(query)` / `fetch(id)` read-only tools over the Plan 5 intelligence tools (ids = report ids, `url` = the
      dashboard deep link). Only if a pilot asks for deep research.

### Task 9 — Launch gate
- [ ] All **[BLOCKS LAUNCH]** tests in the gap analysis (P0 + P1) green in CI on synthetic data.
- [ ] Manual connection with each client in §1 against a staging deployment; results recorded with date and versions.
- [ ] Privacy policy and DPA: OAuth grants as processing, proxy sub-processor, AI clients as recipients chosen by the
      customer (jurist review).
- [ ] Runbook `docs/runbooks/mcp-plan4-rollout.md`: deploy order (schema → functions → proxy → DNS → dist FTP),
      rollback (DNS back, functions previous version), revoke-all switch.

## 5. Tests (summary)
| Suite | Cases |
|---|---|
| Transport conformance | per version: initialize/discover, header mismatch, unsupported version, notifications 202, GET 405, batch rejected, Origin 403 |
| OAuth | PKCE S256 only; code reuse; code expiry; redirect exact match; `resource` mismatch; token for other resource/issuer; query-string token; refresh rotation + reuse revokes family; revocation immediate |
| Isolation | grant for site A cannot read site B by any tool/argument; multi-site grant cannot reach an unselected site; site ownership change revokes |
| Registration | CIMD SSRF guard (private IP, redirect, size, timeout, `client_id` mismatch); DCR without `application_type` rejected |
| Consent | CSRF, framing blocked, deny path, unverified-client label |
| E2E clients | scripted: Claude Code (`claude mcp add` + one call); manual: ChatGPT, Claude, Cursor, n8n |
