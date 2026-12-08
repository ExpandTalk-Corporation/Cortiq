# MCP Plan 2 — GA4 OAuth Implementation Plan

> **Amended 2026-12-08** (`docs/superpowers/specs/2026-12-08-mcp-gap-analysis.md`, P2 GA4):
> - Retiring the shared service account (Task 11) is a required outcome, not a follow-up: no service-account branch,
>   secret deleted, account removed from every property, `sites.ga_property_id` dropped. A static test fails on any
>   `GA4_SERVICE_ACCOUNT_KEY` reference.
> - `cortiq_ga4_report` output is privacy-reviewed: dimension whitelist without sub-country geography, query strings or
>   user-scoped dimensions; small-cell suppression; Plan 5 response envelope (`method: 'ga4'`, sampling/thresholding
>   in `quality.reasons`).
> - Audit findings F1–F5 (org self-owner insert, `ga4-import` writes, debug functions in the UI, error leaks, date
>   validation) are fixed in a separate small security PR **before** this plan; F6–F12 are folded into the
>   `_shared/ga4.ts` migration here.

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to carry this plan out task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shared GA4 service account with per-site Google sign-in. The GA4 property must be picked from
the customer's own list and re-checked on the server. Every GA4 function runs through one client, and a `cortiq_ga4_report`
MCP tool sits behind the `ga4:read` permission.

**Architecture:**
- **Crypto:** a shared `_shared/secret-box.ts` (AES-GCM seal plus HMAC state, one purpose per integration) is pulled
  out of the Google Ads helper. GA4 gets its own key and AAD.
- **Sign-in:** a new `ga4-oauth` Edge Function runs start → Google consent (PKCE, nonce used once) → callback →
  property pick, checked against a fresh `accountSummaries.list`.
- **Storage:** tokens are sealed in a table only the service role can read. The connection row can be read by the owner.
- **One client:** `_shared/ga4.ts` (`ga4Client`) is the only code that talks to the GA4 Data API. A failed refresh
  (`invalid_grant`) or a 403 marks the connection `needs_reconnect`, with no fallback.
- **Rollout:** the pilot runs on Expandtalk's own sites. After 7 days on OAuth, the service account and
  `sites.ga_property_id` are retired.

**Tech Stack:** Deno Edge Functions (Supabase), PostgreSQL + RLS, React 18 + TanStack Query, Node `node:test` foundation
tests (`edge-harness.mjs`, PGlite for migrations), Google OAuth 2.0, GA4 Data API v1beta, GA4 Admin API v1beta.

**Spec:** `docs/superpowers/specs/2026-12-06-mcp-architecture-design.md`. This plan covers §6, §8 (GA4 parts),
§10 "Plan 2" and §12 Q4.

**Depends on Plan 1:** Task 10 uses Plan 1's tool contract (Plan 1 Task 9 "Contract for Plans 2 and 3", Task 10
pipeline): metadata in `CATALOG` (`catalog.ts`), the handler as `export const cortiq_x: ToolHandler` in
`_shared/mcp/tools/*.ts`, data sources only via `ctx.services` (built by the pipeline from `deps.services(siteId)`),
caller-facing errors as `throw new ToolError(code, message)`, and permission `'ga4:read'` (already in Plan 1's
`Permission` and the `mcp_tool_calls.permission` CHECK). A handler never receives a service-role client.

Tasks 1–9 and 11–12 do not depend on Plan 1 and can start right away. Task 10 starts once Plan 1 Task "registry" is merged.

**Global Constraints:**
- Never write customer names, customer domains, GA4 property ids, measurement ids or site ids in code, tests, fixtures,
  commits or docs. Tests use synthetic ids only (`11111111-…`, property `123456789`).
- The DB is shared with other apps. Run every migration as `supabase db push --remote --dry-run` first, read the
  output, then `supabase db push --remote --yes`. Never edit an applied migration.
- Migrations in this plan: `20261226000001_ga4_oauth.sql`, `20261226000002_mcp_ga4_outcomes.sql` (Task 10) and
  `20261226000003_drop_ga_property_id.sql` (Task 11). All come after Plan 1's range, which ends at `20261224000003`.
- No new feature is turned on for external customers until the isolation suite (spec §9) passes and the DPA/privacy
  update (Task 12) is jurist-reviewed. Until then, connecting and the `ga4:read` key option are limited to admins, and
  the pilot runs only on Expandtalk's own sites.
- Refresh tokens are never logged, returned or stored unsealed. No response echoes a Google error body: use fixed
  error codes only.
- Only the owner (`sites.user_id`) may connect, pick a property or disconnect, which matches the RLS on
  `ga4_connections`. Org members may read reports through the GA4 functions (`requireSiteAccess`).
- `.gitignore` here is a normal repo ignore. New files under `supabase/`, `src/`, `tests/`, `scripts/` and `docs/`
  are tracked.
- Frontend copy is in English.

**Review Focus (for the reviewer of each PR):**
1. **State and PKCE:** the nonce is used once (a replayed state fails before any Google call). The PKCE verifier is
   never in the state, and the redirect URI is fixed on the server.
2. **Exact scope:** the scope must equal `analytics.readonly` exactly. Any extra granted scope rejects the
   connection and revokes the token.
3. **Property check:** `select_property` re-checks the property against a *fresh* `accountSummaries.list` call made
   with the customer's own token. The client-sent list is never trusted.
4. **No fallback:** no code path reads `GA4_SERVICE_ACCOUNT_KEY` or `sites.ga_property_id` after Task 9. A static test
   enforces this.
5. **Token cache:** the access-token cache key includes the sealed token, so a reconnect never reuses another
   account's access token.
6. **Grants and cascade:** `ga4_tokens` and `ga4_oauth_nonces` have no grants for anon/authenticated. Every table
   cascades on site delete.

---

## File map

| File | Action | Responsibility |
|---|---|---|
| `supabase/functions/_shared/secret-box.ts` | create | Purpose-scoped AES-GCM seal/open and HMAC state with nonce; versioned prefixes for key rotation |
| `supabase/functions/_shared/google-ads-oauth.ts` | modify | Delegate seal/state to `secret-box.ts` with the Ads purpose; exported API unchanged |
| `supabase/migrations/20261226000001_ga4_oauth.sql` | create | `ga4_connections`, `ga4_tokens`, `ga4_oauth_nonces`, `consume_ga4_oauth_nonce()` |
| `supabase/functions/_shared/ga4-oauth.ts` | create | Pure helpers: scope, PKCE, authorize URL, scope check, account summary parsing, token error parsing |
| `supabase/functions/ga4-oauth/index.ts` | create | Actions `start`, `callback`, `properties`, `select_property`, `check`, `disconnect` |
| `supabase/functions/_shared/ga4.ts` | create | `ga4Client(svc, siteId)` with `runReport`, `runRealtimeReport`, `getMetadata`; `Ga4Error`; `ga4ErrorResponse` |
| `supabase/functions/ga4-{ai-traffic,import,kpi-dashboard,monthly-kpi,search-terms,segment-data,traffic-sources}/index.ts` | modify | Use `ga4Client`, `requireSiteAccess`; service-account code removed |
| `supabase/functions/ga4-kpi-dashboard-debug/`, `ga4-search-terms-debug/` | delete | Replaced by `ga4-oauth` `check` |
| `supabase/config.toml` | modify | `ga4-oauth` block; all GA4 functions `verify_jwt = true`; debug blocks removed |
| `supabase/functions/_shared/mcp/tools/ga4.ts` + `services.ts` | create | `cortiq_ga4_report` handler; `ctx.services.ga4` bound to the authorized site |
| `supabase/migrations/20261226000002_mcp_ga4_outcomes.sql` | create | GA4 outcomes in the `mcp_tool_calls` outcome CHECK |
| `src/hooks/useGa4Connection.ts` | create | Read the connection row (owner RLS) + `ga4OAuth()` invoke wrapper |
| `src/pages/auth/Ga4CallbackPage.tsx` + `src/App.tsx` | create / modify | `/auth/ga4-callback` route |
| `src/components/dashboard/GoogleAnalyticsIntegration.tsx` | modify | Connect / pick property / reconnect / disconnect; manual property field removed |
| `src/hooks/useAcquisitionReadiness.ts`, `src/components/dashboard/setup/acquisitionSteps.tsx` | modify | Readiness from `ga4_connections`; OAuth setup copy |
| `src/hooks/useGASegmentAnalytics.tsx`, `src/components/dashboard/TrafficSourcesAnalysis.tsx`, `src/components/dashboard/tabs/KPITab.tsx` | modify | Connection checks from `useGa4Connection`; debug buttons → `check` |
| `scripts/ga4-pilot-compare.mjs` | create | Capture a fixed report through a GA4 function and compare two captures |
| `supabase/migrations/20261226000003_drop_ga_property_id.sql` | create | Drop the #232 guard triggers/functions and `sites.ga_property_id` |
| `tests/foundation/edge-harness.mjs` | modify | `mockDatabase` gains `delete()` |
| `tests/foundation/secret-box.test.mjs`, `ga4-oauth-migration.test.mjs`, `ga4-oauth-helpers.test.mjs`, `ga4-oauth.test.mjs`, `ga4-client.test.mjs`, `ga4-no-service-account.test.mjs`, `ga4-pilot-compare.test.mjs`, `mcp-ga4-report.test.mjs`, `ga-property-drop.test.mjs` | create | Tests per task |
| `tests/foundation/ga4-kpi-access.test.mjs`, `ga-property-guard.test.mjs` | modify | Function list, OAuth mocks; guard test retired with the column |
| `GDPR.md`, `src/content/privacy.ts`, `src/content/privacy-sv.ts`, `docs/legal/drafts/dpa-1.9-ga4-read-access.md` | modify / create | GA4 read access disclosed (Task 12) |

Test commands: `node --test tests/foundation/<file>.test.mjs` for one file, `npm run -s test:foundation` for all.

---

### Task 1: Extract `_shared/secret-box.ts` (purpose-scoped seal + state)

**Files:**
- Create: `supabase/functions/_shared/secret-box.ts`
- Modify: `supabase/functions/_shared/google-ads-oauth.ts` (lines 1–129: seal/state body replaced by delegation)
- Test: `tests/foundation/secret-box.test.mjs` (new); `tests/foundation/google-ads-oauth.test.mjs` must stay green unchanged

**Interfaces:**
```ts
export interface SealPurpose {
  /** Env var per seal version; the first entry is the version new seals use. */
  keys: ReadonlyArray<{ version: 'v1' | 'v2'; env: string; aad: string }>;
  stateInfo: string;            // HMAC label for state key derivation
  stateTtlSeconds: number;
}
export const GOOGLE_ADS_PURPOSE: SealPurpose;   // v1, GOOGLE_ADS_TOKEN_KEY, 'cortiq-google-ads-refresh-token-v1'
export const GA4_PURPOSE: SealPurpose;          // v1, GA4_TOKEN_KEY, 'cortiq-ga4-refresh-token-v1'
export function keyFromEnv(env: string): string;
export async function seal(plain: string, purpose: SealPurpose, keys?: Record<string, string>): Promise<string>;
export async function open(sealed: string, purpose: SealPurpose, keys?: Record<string, string>): Promise<string>;
export async function signState(input: { siteId: string; userId: string }, purpose: SealPurpose,
  keyB64?: string, nowSeconds?: number): Promise<{ state: string; nonce: string }>;
export async function verifyState(state: unknown, userId: string, purpose: SealPurpose,
  keyB64?: string, nowSeconds?: number): Promise<StateCheck>;
```
`keys` maps env name → base64 key and defaults to `Deno.env`. State keys come from the purpose's **first** key.

- [ ] **Step 1: Write the failing test** `tests/foundation/secret-box.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GA4_PURPOSE, GOOGLE_ADS_PURPOSE, open, seal, signState, verifyState,
} from '../../supabase/functions/_shared/secret-box.ts';
import { openToken, sealToken } from '../../supabase/functions/_shared/google-ads-oauth.ts';

const k1 = Buffer.alloc(32, 7).toString('base64');
const k2 = Buffer.alloc(32, 8).toString('base64');
const site = '11111111-1111-4111-8111-111111111111';
const user = '22222222-2222-4222-8222-222222222222';

test('GA4 and Google Ads seals do not open under each other even with the same key bytes', async () => {
  const ga4 = await seal('1//ga4', GA4_PURPOSE, { GA4_TOKEN_KEY: k1 });
  assert.match(ga4, /^v1:/);
  assert.equal(await open(ga4, GA4_PURPOSE, { GA4_TOKEN_KEY: k1 }), '1//ga4');
  await assert.rejects(open(ga4, GOOGLE_ADS_PURPOSE, { GOOGLE_ADS_TOKEN_KEY: k1 }), 'AAD differs');
  const ads = await sealToken('1//ads', k1);
  await assert.rejects(open(ads, GA4_PURPOSE, { GA4_TOKEN_KEY: k1 }));
});

test('the Google Ads wrapper still reads tokens sealed before the extraction (v1 + Ads AAD)', async () => {
  const sealed = await seal('1//old', GOOGLE_ADS_PURPOSE, { GOOGLE_ADS_TOKEN_KEY: k1 });
  assert.equal(await openToken(sealed, k1), '1//old');
});

test('key rotation: a v2 purpose seals with v2 and still opens v1 tokens', async () => {
  const rotated = {
    ...GA4_PURPOSE,
    keys: [
      { version: 'v2', env: 'GA4_TOKEN_KEY_V2', aad: 'cortiq-ga4-refresh-token-v2' },
      { version: 'v1', env: 'GA4_TOKEN_KEY', aad: 'cortiq-ga4-refresh-token-v1' },
    ],
  };
  const keys = { GA4_TOKEN_KEY: k1, GA4_TOKEN_KEY_V2: k2 };
  const old = await seal('1//a', GA4_PURPOSE, { GA4_TOKEN_KEY: k1 });
  const fresh = await seal('1//b', rotated, keys);
  assert.match(fresh, /^v2:/);
  assert.equal(await open(old, rotated, keys), '1//a');
  assert.equal(await open(fresh, rotated, keys), '1//b');
  await assert.rejects(open(fresh, GA4_PURPOSE, { GA4_TOKEN_KEY: k1 }), /unknown token format/);
});

test('a missing or short key is refused with the env name', async () => {
  await assert.rejects(seal('x', GA4_PURPOSE, { GA4_TOKEN_KEY: '' }), /GA4_TOKEN_KEY must be 32 bytes/);
  await assert.rejects(seal('x', GA4_PURPOSE, { GA4_TOKEN_KEY: Buffer.alloc(16).toString('base64') }), /32 bytes/);
});

test('state is purpose-bound and returns its nonce', async () => {
  const now = 1_800_000_000;
  const { state, nonce } = await signState({ siteId: site, userId: user }, GA4_PURPOSE, k1, now);
  assert.match(nonce, /^[A-Za-z0-9_-]{22}$/);
  const ok = await verifyState(state, user, GA4_PURPOSE, k1, now + 1);
  assert.equal(ok.ok, true);
  assert.equal(ok.state.nonce, nonce);
  assert.deepEqual(await verifyState(state, user, GOOGLE_ADS_PURPOSE, k1, now + 1), { ok: false, reason: 'signature' });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/secret-box.test.mjs`
Expected: FAIL with "Cannot find module … secret-box.ts".

- [ ] **Step 3: Implement `supabase/functions/_shared/secret-box.ts`**

```ts
// Purpose-scoped secrets for OAuth integrations (Google Ads, GA4).
//
// - seal/open: AES-256-GCM with a per-purpose key and AAD. The prefix (`v1:`, `v2:`) names the key version, so a
//   key can be rotated by adding a version in front: new seals use the first entry, old tokens still open.
// - signState/verifyState: an HMAC-signed, short-lived payload (site, user, nonce, expiry). The HMAC key is derived
//   from the purpose's current token key with a purpose label, so a state from one integration never verifies in
//   another. The nonce is returned so the caller can store it for single use.
//
// No imports and no Deno-only APIs at module level, so foundation tests import this file directly in Node.

export interface SealPurpose {
  keys: ReadonlyArray<{ version: 'v1' | 'v2'; env: string; aad: string }>;
  stateInfo: string;
  stateTtlSeconds: number;
}

export const GOOGLE_ADS_PURPOSE: SealPurpose = {
  keys: [{ version: 'v1', env: 'GOOGLE_ADS_TOKEN_KEY', aad: 'cortiq-google-ads-refresh-token-v1' }],
  stateInfo: 'cortiq-google-ads-oauth-state-v1',
  stateTtlSeconds: 10 * 60,
};

export const GA4_PURPOSE: SealPurpose = {
  keys: [{ version: 'v1', env: 'GA4_TOKEN_KEY', aad: 'cortiq-ga4-refresh-token-v1' }],
  stateInfo: 'cortiq-ga4-oauth-state-v1',
  stateTtlSeconds: 10 * 60,
};

const enc = new TextEncoder();
const toB64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const toB64Url = (bytes: Uint8Array) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64Url = (s: string) => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  return fromB64(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
};

export function keyFromEnv(env: string): string {
  // deno-lint-ignore no-explicit-any
  return (globalThis as any).Deno?.env?.get(env) ?? '';
}

function rawKey(keyB64: string, env: string): Uint8Array<ArrayBuffer> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromB64(keyB64);
  } catch {
    raw = new Uint8Array(0);
  }
  if (raw.length !== 32) throw new Error(`${env} must be 32 bytes, base64-encoded`);
  return raw;
}

const keyOf = (env: string, keys?: Record<string, string>) => keys ? (keys[env] ?? '') : keyFromEnv(env);

export async function seal(plain: string, purpose: SealPurpose, keys?: Record<string, string>): Promise<string> {
  if (!plain) throw new Error('nothing to seal');
  const k = purpose.keys[0];
  const key = await crypto.subtle.importKey('raw', rawKey(keyOf(k.env, keys), k.env), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(k.aad) }, key, enc.encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `${k.version}:${toB64(out)}`;
}

export async function open(sealed: string, purpose: SealPurpose, keys?: Record<string, string>): Promise<string> {
  const k = typeof sealed === 'string' ? purpose.keys.find((x) => sealed.startsWith(`${x.version}:`)) : undefined;
  if (!k) throw new Error('unknown token format');
  const key = await crypto.subtle.importKey('raw', rawKey(keyOf(k.env, keys), k.env), 'AES-GCM', false, ['decrypt']);
  const buf = fromB64(sealed.slice(k.version.length + 1));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12), additionalData: enc.encode(k.aad) }, key, buf.slice(12));
  return new TextDecoder().decode(pt);
}

async function stateKey(purpose: SealPurpose, keyB64: string): Promise<CryptoKey> {
  const env = purpose.keys[0].env;
  const master = await crypto.subtle.importKey('raw', rawKey(keyB64, env), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const derived = new Uint8Array(await crypto.subtle.sign('HMAC', master, enc.encode(purpose.stateInfo)));
  return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export interface OAuthState { siteId: string; userId: string; nonce: string; exp: number }
export type StateCheck = { ok: true; state: OAuthState } | { ok: false; reason: 'malformed' | 'signature' | 'expired' | 'user' };

export async function signState(
  input: { siteId: string; userId: string },
  purpose: SealPurpose,
  keyB64: string = keyFromEnv(purpose.keys[0].env),
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ state: string; nonce: string }> {
  const nonce = toB64Url(crypto.getRandomValues(new Uint8Array(16)));
  const body = toB64Url(enc.encode(JSON.stringify({ s: input.siteId, u: input.userId, n: nonce, e: nowSeconds + purpose.stateTtlSeconds })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await stateKey(purpose, keyB64), enc.encode(body)));
  return { state: `${body}.${toB64Url(sig)}`, nonce };
}

/** Verify signature, expiry and that the state was issued to `userId`. Never throws on bad input. */
export async function verifyState(
  state: unknown,
  userId: string,
  purpose: SealPurpose,
  keyB64: string = keyFromEnv(purpose.keys[0].env),
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<StateCheck> {
  if (typeof state !== 'string' || state.length > 2048) return { ok: false, reason: 'malformed' };
  const parts = state.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = fromB64Url(parts[1]);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!(await crypto.subtle.verify('HMAC', await stateKey(purpose, keyB64), sig, enc.encode(parts[0])))) {
    return { ok: false, reason: 'signature' };
  }
  let p: { s?: unknown; u?: unknown; n?: unknown; e?: unknown };
  try {
    p = JSON.parse(new TextDecoder().decode(fromB64Url(parts[0])));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof p.s !== 'string' || typeof p.u !== 'string' || typeof p.n !== 'string' || typeof p.e !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (p.e < nowSeconds) return { ok: false, reason: 'expired' };
  if (p.u !== userId) return { ok: false, reason: 'user' };
  return { ok: true, state: { siteId: p.s, userId: p.u, nonce: p.n, exp: p.e } };
}
```

- [ ] **Step 4: Make `google-ads-oauth.ts` delegate (exported API unchanged)**

Replace everything from `const SEAL_PREFIX` through the end of `verifyState` (lines 13–129) with:

```ts
import {
  GOOGLE_ADS_PURPOSE, keyFromEnv, open, type OAuthState, seal, signState as signPurposeState, type StateCheck,
  verifyState as verifyPurposeState,
} from './secret-box.ts';

export type { OAuthState, StateCheck };
export const STATE_TTL_SECONDS = GOOGLE_ADS_PURPOSE.stateTtlSeconds;

export function tokenKeyFromEnv(): string {
  return keyFromEnv('GOOGLE_ADS_TOKEN_KEY');
}

export function sealToken(plain: string, keyB64: string = tokenKeyFromEnv()): Promise<string> {
  return seal(plain, GOOGLE_ADS_PURPOSE, { GOOGLE_ADS_TOKEN_KEY: keyB64 });
}

export function openToken(sealed: string, keyB64: string = tokenKeyFromEnv()): Promise<string> {
  return open(sealed, GOOGLE_ADS_PURPOSE, { GOOGLE_ADS_TOKEN_KEY: keyB64 });
}

export async function signState(
  input: { siteId: string; userId: string }, keyB64: string = tokenKeyFromEnv(), nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  return (await signPurposeState(input, GOOGLE_ADS_PURPOSE, keyB64, nowSeconds)).state;
}

export function verifyState(
  state: unknown, userId: string, keyB64: string = tokenKeyFromEnv(), nowSeconds = Math.floor(Date.now() / 1000),
): Promise<StateCheck> {
  return verifyPurposeState(state, userId, GOOGLE_ADS_PURPOSE, keyB64, nowSeconds);
}
```

Update the file header comment: keep the first two bullets and replace the "No imports" line with
"Sealing and state live in secret-box.ts (purpose GOOGLE_ADS_PURPOSE); this file keeps the Ads-specific API."

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/secret-box.test.mjs tests/foundation/google-ads-oauth.test.mjs`
Expected: PASS for all tests. The Ads test file is unchanged: the error text for a short key is still
"GOOGLE_ADS_TOKEN_KEY must be 32 bytes", which matches `/32 bytes/`.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/secret-box.ts supabase/functions/_shared/google-ads-oauth.ts tests/foundation/secret-box.test.mjs
git commit -m "refactor(oauth): purpose-scoped secret-box shared by Google Ads and GA4"
```

---

### Task 2: Migration `20261226000001_ga4_oauth.sql`

**Files:**
- Create: `supabase/migrations/20261226000001_ga4_oauth.sql`
- Test: `tests/foundation/ga4-oauth-migration.test.mjs`

**Interfaces (SQL):**
- **`ga4_connections`:**
  - Columns: `site_id` PK FK→sites CASCADE, `status`, `property_id`, `property_name`, `account_name`,
    `accessible_properties` jsonb, `scope`, `verified_at`, `last_error`, `connected_by` FK→auth.users SET NULL,
    `connected_at`, `updated_at`.
  - Access: owner SELECT only.
- **`ga4_tokens`:** `site_id` PK FK CASCADE, `refresh_token_sealed` (`v1:`/`v2:`), `updated_at`. Service role only.
- **`ga4_oauth_nonces`:** `nonce` PK, `site_id` FK CASCADE, `user_id` FK→auth.users CASCADE, `code_verifier`,
  `expires_at`. Service role only.
- **`consume_ga4_oauth_nonce(p_nonce text, p_user uuid, p_site uuid) RETURNS text`:** returns the code verifier once
  and NULL afterwards, or when expired or bound to another user/site. Service role only.

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-oauth-migration.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SITE = '11111111-1111-4111-8111-111111111111';
const SITE2 = '33333333-3333-4333-8333-333333333333';
const sql = readFileSync(new URL('../../supabase/migrations/20261226000001_ga4_oauth.sql', import.meta.url), 'utf8');

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    GRANT SELECT ON public.sites TO authenticated, service_role;
    INSERT INTO auth.users VALUES ('${OWNER}'), ('${OTHER}');
    INSERT INTO public.sites VALUES ('${SITE}', '${OWNER}'), ('${SITE2}', '${OTHER}');
  `);
  await db.exec(sql);
  await db.exec(`
    INSERT INTO public.ga4_connections (site_id, status, property_id, property_name, verified_at, connected_by)
      VALUES ('${SITE}', 'connected', '123456789', 'Synthetic', now(), '${OWNER}'),
             ('${SITE2}', 'pending_property', NULL, NULL, NULL, '${OTHER}');
    INSERT INTO public.ga4_tokens (site_id, refresh_token_sealed) VALUES ('${SITE}', 'v1:abc'), ('${SITE2}', 'v1:def');
  `);
  return db;
}

async function as(db, role, sub, query) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${sub ?? ''}', false);`);
  try { return await db.query(query); } finally { await db.exec('RESET ROLE;'); }
}

test('owner reads only their own connection; tokens and nonces are invisible to clients', async () => {
  const db = await setup();
  const own = await as(db, 'authenticated', OWNER, 'SELECT site_id FROM public.ga4_connections');
  assert.deepEqual(own.rows.map((r) => r.site_id), [SITE]);
  await assert.rejects(as(db, 'authenticated', OWNER, 'SELECT * FROM public.ga4_tokens'), /permission denied/);
  await assert.rejects(as(db, 'authenticated', OWNER, 'SELECT * FROM public.ga4_oauth_nonces'), /permission denied/);
  await assert.rejects(as(db, 'anon', null, 'SELECT * FROM public.ga4_connections'), /permission denied/);
});

test('clients cannot write a connection (a property can only be bound by the function)', async () => {
  const db = await setup();
  await assert.rejects(as(db, 'authenticated', OWNER,
    `UPDATE public.ga4_connections SET property_id = '999' WHERE site_id = '${SITE}'`), /permission denied/);
  await assert.rejects(as(db, 'authenticated', OWNER,
    `INSERT INTO public.ga4_connections (site_id, status) VALUES ('${SITE2}', 'pending_property')`), /permission denied/);
});

test('constraints: connected needs a numeric property and verified_at; tokens must be sealed', async () => {
  const db = await setup();
  await assert.rejects(db.exec(`UPDATE public.ga4_connections SET verified_at = NULL WHERE site_id = '${SITE}'`));
  await assert.rejects(db.exec(`UPDATE public.ga4_connections SET property_id = 'properties/1' WHERE site_id = '${SITE}'`));
  await assert.rejects(db.exec(`UPDATE public.ga4_connections SET status = 'active' WHERE site_id = '${SITE}'`));
  await assert.rejects(db.exec(`UPDATE public.ga4_tokens SET refresh_token_sealed = '1//plain' WHERE site_id = '${SITE}'`));
});

test('deleting a site deletes its connection, token and nonces', async () => {
  const db = await setup();
  await db.exec(`INSERT INTO public.ga4_oauth_nonces (nonce, site_id, user_id, code_verifier, expires_at)
    VALUES ('n1', '${SITE}', '${OWNER}', 'v', now() + interval '10 minutes')`);
  await db.exec(`DELETE FROM public.sites WHERE id = '${SITE}'`);
  for (const t of ['ga4_connections', 'ga4_tokens', 'ga4_oauth_nonces']) {
    const r = await db.query(`SELECT count(*)::int AS n FROM public.${t} WHERE site_id = '${SITE}'`);
    assert.equal(r.rows[0].n, 0, t);
  }
});

test('a nonce is consumed once, only by its user and site, and never after expiry', async () => {
  const db = await setup();
  await db.exec(`INSERT INTO public.ga4_oauth_nonces (nonce, site_id, user_id, code_verifier, expires_at) VALUES
    ('n1', '${SITE}', '${OWNER}', 'verifier-1', now() + interval '10 minutes'),
    ('n2', '${SITE}', '${OWNER}', 'verifier-2', now() - interval '1 second')`);
  const take = (n, u, s) => as(db, 'service_role', null, `SELECT public.consume_ga4_oauth_nonce('${n}', '${u}', '${s}') AS v`);
  assert.equal((await take('n1', OTHER, SITE)).rows[0].v, null, 'other user');
  assert.equal((await take('n1', OWNER, SITE2)).rows[0].v, null, 'other site');
  assert.equal((await take('n1', OWNER, SITE)).rows[0].v, 'verifier-1');
  assert.equal((await take('n1', OWNER, SITE)).rows[0].v, null, 'replay');
  assert.equal((await take('n2', OWNER, SITE)).rows[0].v, null, 'expired');
  await assert.rejects(as(db, 'authenticated', OWNER, `SELECT public.consume_ga4_oauth_nonce('n1', '${OWNER}', '${SITE}')`), /permission denied/);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-oauth-migration.test.mjs`
Expected: FAIL with ENOENT for the migration file.

- [ ] **Step 3: Write `supabase/migrations/20261226000001_ga4_oauth.sql`**

```sql
-- GA4 per-site Google sign-in (MCP architecture spec §6.2–6.3).
-- ga4_connections: which GA4 property a site reports on, picked by the owner from the properties their own Google
--   account can read and re-checked by the ga4-oauth function. Owner may read; only the service role writes.
-- ga4_tokens: the refresh token sealed with GA4_TOKEN_KEY (AAD cortiq-ga4-refresh-token-v1). Service role only.
-- ga4_oauth_nonces: single-use state nonces and PKCE verifiers for the 10-minute consent round trip.
-- Every row is removed with its site (ON DELETE CASCADE).

CREATE TABLE IF NOT EXISTS public.ga4_connections (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending_property', 'connected', 'needs_reconnect')),
  property_id text CHECK (property_id ~ '^[0-9]{1,20}$'),
  property_name text,
  account_name text,
  accessible_properties jsonb NOT NULL DEFAULT '[]'::jsonb,
  scope text,
  verified_at timestamptz,
  last_error text CHECK (last_error IN ('invalid_grant', 'property_forbidden', 'property_not_accessible')),
  connected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga4_connected_is_verified CHECK (status <> 'connected' OR (property_id IS NOT NULL AND verified_at IS NOT NULL))
);
ALTER TABLE public.ga4_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga4_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga4_connections TO authenticated;
GRANT ALL ON public.ga4_connections TO service_role;
DROP POLICY IF EXISTS ga4_connections_owner_select ON public.ga4_connections;
CREATE POLICY ga4_connections_owner_select ON public.ga4_connections
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
COMMENT ON TABLE public.ga4_connections IS
  'GA4 property per site, bound through the ga4-oauth function after a server-side check against the owner''s accountSummaries. Owner SELECT only.';

CREATE TABLE IF NOT EXISTS public.ga4_tokens (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  refresh_token_sealed text NOT NULL CHECK (refresh_token_sealed LIKE 'v1:%' OR refresh_token_sealed LIKE 'v2:%'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga4_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga4_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga4_tokens TO service_role;
COMMENT ON TABLE public.ga4_tokens IS
  'Sealed GA4 refresh tokens (AES-GCM, GA4_TOKEN_KEY). Service role only; never returned to a client.';

CREATE TABLE IF NOT EXISTS public.ga4_oauth_nonces (
  nonce text PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.ga4_oauth_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga4_oauth_nonces FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga4_oauth_nonces TO service_role;
COMMENT ON TABLE public.ga4_oauth_nonces IS
  'Single-use OAuth state nonces with their PKCE verifier (10 min). Service role only.';

-- Returns the PKCE verifier once; NULL on replay, expiry or another user/site. Also sweeps expired rows.
CREATE OR REPLACE FUNCTION public.consume_ga4_oauth_nonce(p_nonce text, p_user uuid, p_site uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  DELETE FROM public.ga4_oauth_nonces WHERE expires_at < now();
  DELETE FROM public.ga4_oauth_nonces
   WHERE nonce = p_nonce AND user_id = p_user AND site_id = p_site
  RETURNING code_verifier INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.consume_ga4_oauth_nonce(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ga4_oauth_nonce(text, uuid, uuid) TO service_role;
```

- [ ] **Step 4: Run the test**

Run: `node --test tests/foundation/ga4-oauth-migration.test.mjs`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261226000001_ga4_oauth.sql tests/foundation/ga4-oauth-migration.test.mjs
git commit -m "feat(ga4): ga4_connections, sealed ga4_tokens and single-use OAuth nonces"
```

(Not pushed to the DB here; Task 8 pushes it.)

---

### Task 3: Pure helpers `_shared/ga4-oauth.ts`

**Files:**
- Create: `supabase/functions/_shared/ga4-oauth.ts`
- Test: `tests/foundation/ga4-oauth-helpers.test.mjs`

**Interfaces:**
```ts
export const GA4_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
export async function pkcePair(): Promise<{ verifier: string; challenge: string }>;
export function buildGa4AuthorizeUrl(clientId: string, redirectUri: string, state: string, codeChallenge: string): string;
export function scopeIsExact(scope: unknown): boolean;
export interface Ga4Property { property_id: string; property_name: string | null; account_name: string | null }
export function parseAccountSummaries(json: unknown, max?: number): Ga4Property[];
export function tokenErrorCode(body: unknown): 'invalid_grant' | 'other';
export function ga4RedirectUri(frontendUrl: string | undefined): string;
```

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-oauth-helpers.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildGa4AuthorizeUrl, GA4_SCOPE, ga4RedirectUri, parseAccountSummaries, pkcePair, scopeIsExact, tokenErrorCode,
} from '../../supabase/functions/_shared/ga4-oauth.ts';

test('PKCE challenge is the S256 of the verifier', async () => {
  const { verifier, challenge } = await pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
});

test('authorize URL: read-only scope only, offline, forced consent, PKCE, no incremental scopes', () => {
  const u = new URL(buildGa4AuthorizeUrl('cid', 'https://cortiq.se/auth/ga4-callback', 'st', 'ch'));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), GA4_SCOPE);
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('prompt'), 'consent');
  assert.equal(u.searchParams.get('include_granted_scopes'), 'false');
  assert.equal(u.searchParams.get('code_challenge'), 'ch');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://cortiq.se/auth/ga4-callback');
});

test('scope must be exactly analytics.readonly', () => {
  assert.equal(scopeIsExact(GA4_SCOPE), true);
  assert.equal(scopeIsExact(` ${GA4_SCOPE} `), true);
  assert.equal(scopeIsExact(`${GA4_SCOPE} https://www.googleapis.com/auth/analytics.edit`), false);
  assert.equal(scopeIsExact(`${GA4_SCOPE} openid`), false);
  assert.equal(scopeIsExact('https://www.googleapis.com/auth/analytics'), false);
  assert.equal(scopeIsExact(undefined), false);
});

test('account summaries flatten to numeric property ids and drop malformed rows', () => {
  const json = { accountSummaries: [
    { displayName: 'Account A', propertySummaries: [
      { property: 'properties/123456789', displayName: 'Prop 1' },
      { property: 'properties/abc', displayName: 'Bad' },
      { displayName: 'No id' },
    ] },
    { displayName: 'Account B', propertySummaries: [{ property: 'properties/987654321', displayName: 'Prop 2' }] },
    { displayName: 'Empty' },
  ] };
  assert.deepEqual(parseAccountSummaries(json), [
    { property_id: '123456789', property_name: 'Prop 1', account_name: 'Account A' },
    { property_id: '987654321', property_name: 'Prop 2', account_name: 'Account B' },
  ]);
  assert.deepEqual(parseAccountSummaries(null), []);
  assert.equal(parseAccountSummaries(json, 1).length, 1);
});

test('token error parsing recognises invalid_grant only', () => {
  assert.equal(tokenErrorCode({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), 'invalid_grant');
  assert.equal(tokenErrorCode({ error: 'invalid_client' }), 'other');
  assert.equal(tokenErrorCode('nope'), 'other');
});

test('redirect URI is fixed to the frontend origin', () => {
  assert.equal(ga4RedirectUri(undefined), 'https://cortiq.se/auth/ga4-callback');
  assert.equal(ga4RedirectUri('https://cortiq.se/'), 'https://cortiq.se/auth/ga4-callback');
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-oauth-helpers.test.mjs`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `supabase/functions/_shared/ga4-oauth.ts`**

```ts
// Pure helpers for the GA4 Google sign-in. No imports with side effects; Node tests import this directly.
import { toB64Url } from './secret-box.ts';

export const GA4_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const MAX_PROPERTIES = 500;

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toB64Url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge: toB64Url(digest) };
}

/** Consent URL: read-only Analytics, offline + forced consent so a refresh token is issued, PKCE S256. */
export function buildGa4AuthorizeUrl(clientId: string, redirectUri: string, state: string, codeChallenge: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GA4_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** The granted scope set must be exactly {analytics.readonly}: no broader or extra scope is accepted. */
export function scopeIsExact(scope: unknown): boolean {
  if (typeof scope !== 'string') return false;
  const parts = scope.trim().split(/\s+/).filter(Boolean);
  return parts.length === 1 && parts[0] === GA4_SCOPE;
}

export interface Ga4Property { property_id: string; property_name: string | null; account_name: string | null }

// deno-lint-ignore no-explicit-any
export function parseAccountSummaries(json: any, max = MAX_PROPERTIES): Ga4Property[] {
  const out: Ga4Property[] = [];
  for (const account of Array.isArray(json?.accountSummaries) ? json.accountSummaries : []) {
    for (const p of Array.isArray(account?.propertySummaries) ? account.propertySummaries : []) {
      const m = typeof p?.property === 'string' ? /^properties\/([0-9]{1,20})$/.exec(p.property) : null;
      if (!m) continue;
      out.push({
        property_id: m[1],
        property_name: typeof p.displayName === 'string' ? p.displayName.slice(0, 200) : null,
        account_name: typeof account.displayName === 'string' ? account.displayName.slice(0, 200) : null,
      });
      if (out.length >= max) return out;
    }
  }
  return out;
}

// deno-lint-ignore no-explicit-any
export function tokenErrorCode(body: any): 'invalid_grant' | 'other' {
  return body && typeof body === 'object' && body.error === 'invalid_grant' ? 'invalid_grant' : 'other';
}

export function ga4RedirectUri(frontendUrl: string | undefined): string {
  return `${(frontendUrl || 'https://cortiq.se').replace(/\/+$/, '')}/auth/ga4-callback`;
}
```

- [ ] **Step 4: Run the test**

Run: `node --test tests/foundation/ga4-oauth-helpers.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/ga4-oauth.ts tests/foundation/ga4-oauth-helpers.test.mjs
git commit -m "feat(ga4): OAuth helpers with PKCE, exact scope check and property parsing"
```

---

### Task 4: `_shared/ga4.ts` — the only GA4 API client

**Files:**
- Create: `supabase/functions/_shared/ga4.ts`
- Test: `tests/foundation/ga4-client.test.mjs`

**Interfaces:**
```ts
export type Ga4ErrorCode = 'ga4_not_configured' | 'ga4_not_connected' | 'ga4_needs_reconnect' | 'ga4_api_error';
export class Ga4Error extends Error { code: Ga4ErrorCode; status: number }
export interface Ga4Metadata { dimensions: string[]; metrics: string[] }
export interface Ga4Client {
  propertyId: string;
  runReport(body: Record<string, unknown>): Promise<any>;
  runRealtimeReport(body: Record<string, unknown>): Promise<any>;
  getMetadata(): Promise<Ga4Metadata>;
}
export interface Ga4Deps { fetch?: typeof fetch; keys?: Record<string, string>; clientId?: string; clientSecret?: string; now?: () => number }
export async function ga4Client(svc: SupabaseLike, siteId: string, deps?: Ga4Deps): Promise<Ga4Client>;
export async function exchangeRefreshToken(refreshToken: string, deps?: Ga4Deps): Promise<{ accessToken: string; expiresIn: number }>;
export function ga4ErrorResponse(e: unknown, headers: Record<string, string>): Response;
export function _resetGa4CachesForTests(): void;
```
Status mapping: `ga4_not_configured` 503, `ga4_not_connected` 409, `ga4_needs_reconnect` 409, `ga4_api_error` 502.

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-client.test.mjs`

```js
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { seal, GA4_PURPOSE } from '../../supabase/functions/_shared/secret-box.ts';
import { _resetGa4CachesForTests, Ga4Error, ga4Client, ga4ErrorResponse } from '../../supabase/functions/_shared/ga4.ts';

const key = Buffer.alloc(32, 5).toString('base64');
const keys = { GA4_TOKEN_KEY: key };
const SITE = '11111111-1111-4111-8111-111111111111';
const base = { keys, clientId: 'cid', clientSecret: 'sec', now: () => 1_800_000_000_000 };

async function db({ connection, sealed }) {
  return mockDatabase((op) => {
    if (op.table === 'ga4_connections' && op.type === 'select') return { data: connection, error: null };
    if (op.table === 'ga4_tokens') return { data: sealed ? { refresh_token_sealed: sealed } : null, error: null };
    return { data: null, error: null };
  });
}

function google(handlers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const [match, respond] of handlers) if (String(url).includes(match)) return respond(init);
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls };
}
const ok = (body) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => _resetGa4CachesForTests());

test('no connection → ga4_not_connected, with no Google call', async () => {
  const d = await db({ connection: null });
  const g = google([]);
  await assert.rejects(ga4Client(d.client, SITE, { ...base, fetch: g.fetch }), (e) => e instanceof Ga4Error && e.code === 'ga4_not_connected');
  assert.equal(g.calls.length, 0);
});

test('pending or needs_reconnect connections are refused without a Google call', async () => {
  for (const [status, code] of [['pending_property', 'ga4_not_connected'], ['needs_reconnect', 'ga4_needs_reconnect']]) {
    const d = await db({ connection: { status, property_id: status === 'needs_reconnect' ? '123456789' : null } });
    const g = google([]);
    await assert.rejects(ga4Client(d.client, SITE, { ...base, fetch: g.fetch }), (e) => e.code === code);
    assert.equal(g.calls.length, 0);
  }
});

test('missing key → ga4_not_configured', async () => {
  const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed: 'v1:xx' });
  await assert.rejects(ga4Client(d.client, SITE, { ...base, keys: { GA4_TOKEN_KEY: '' }, fetch: async () => { throw new Error('no'); } }),
    (e) => e.code === 'ga4_not_configured');
});

test('runReport uses the bound property and caches the access token per sealed token', async () => {
  const sealed = await seal('1//refresh', GA4_PURPOSE, keys);
  const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed });
  const g = google([
    ['oauth2.googleapis.com/token', () => ok({ access_token: 'at-1', expires_in: 3600 })],
    [':runReport', (init) => { assert.equal(init.headers.Authorization, 'Bearer at-1'); return ok({ rows: [] }); }],
  ]);
  const c = await ga4Client(d.client, SITE, { ...base, fetch: g.fetch });
  await c.runReport({ dateRanges: [{ startDate: '2026-01-01', endDate: '2026-01-31' }] });
  const c2 = await ga4Client(d.client, SITE, { ...base, fetch: g.fetch });
  await c2.runReport({});
  assert.equal(g.calls.filter((x) => x.url.includes('/token')).length, 1, 'token exchanged once');
  assert.ok(g.calls.some((x) => x.url === 'https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport'));
  const body = new URLSearchParams(g.calls[0].init.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), '1//refresh');
});

test('a new sealed token (reconnect) never reuses the cached access token', async () => {
  let n = 0;
  const g = google([
    ['/token', () => ok({ access_token: `at-${++n}`, expires_in: 3600 })],
    [':runReport', () => ok({})],
  ]);
  for (const t of ['1//a', '1//b']) {
    const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed: await seal(t, GA4_PURPOSE, keys) });
    await (await ga4Client(d.client, SITE, { ...base, fetch: g.fetch })).runReport({});
  }
  assert.equal(n, 2);
});

test('invalid_grant marks the connection needs_reconnect and does not fall back', async () => {
  const sealed = await seal('1//revoked', GA4_PURPOSE, keys);
  const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed });
  const g = google([['/token', () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })]]);
  await assert.rejects(ga4Client(d.client, SITE, { ...base, fetch: g.fetch }), (e) => e.code === 'ga4_needs_reconnect');
  const upd = d.calls.find((c) => c.table === 'ga4_connections' && c.type === 'update');
  assert.deepEqual(upd.payload.status, 'needs_reconnect');
  assert.equal(upd.payload.last_error, 'invalid_grant');
  assert.deepEqual(upd.filters, [['site_id', SITE]]);
});

test('a 403 on the property marks needs_reconnect; other errors are ga4_api_error without the body', async () => {
  const sealed = await seal('1//x', GA4_PURPOSE, keys);
  const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed });
  const g = google([
    ['/token', () => ok({ access_token: 'at', expires_in: 3600 })],
    [':runReport', () => new Response('{"error":{"message":"secret detail"}}', { status: 403 })],
    [':runRealtimeReport', () => new Response('{"error":{"message":"secret detail"}}', { status: 500 })],
  ]);
  const c = await ga4Client(d.client, SITE, { ...base, fetch: g.fetch });
  await assert.rejects(c.runReport({}), (e) => e.code === 'ga4_needs_reconnect');
  assert.equal(d.calls.find((x) => x.type === 'update').payload.last_error, 'property_forbidden');
  await assert.rejects(c.runRealtimeReport({}), (e) => e.code === 'ga4_api_error' && !e.message.includes('secret'));
});

test('getMetadata returns api names and is cached per property', async () => {
  const sealed = await seal('1//x', GA4_PURPOSE, keys);
  const d = await db({ connection: { status: 'connected', property_id: '123456789' }, sealed });
  const g = google([
    ['/token', () => ok({ access_token: 'at', expires_in: 3600 })],
    ['/metadata', () => ok({ dimensions: [{ apiName: 'date' }, { apiName: 'country' }], metrics: [{ apiName: 'sessions' }] })],
  ]);
  const c = await ga4Client(d.client, SITE, { ...base, fetch: g.fetch });
  assert.deepEqual(await c.getMetadata(), { dimensions: ['date', 'country'], metrics: ['sessions'] });
  await c.getMetadata();
  assert.equal(g.calls.filter((x) => x.url.endsWith('/properties/123456789/metadata')).length, 1);
});

test('ga4ErrorResponse maps codes to fixed statuses and bodies', async () => {
  const r = ga4ErrorResponse(new Ga4Error('ga4_not_connected'), {});
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'ga4_not_connected' });
  const other = ga4ErrorResponse(new Error('boom with detail'), {});
  assert.equal(other.status, 500);
  assert.deepEqual(await other.json(), { error: 'internal_error' });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-client.test.mjs`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `supabase/functions/_shared/ga4.ts`**

```ts
// The only GA4 API client. Every GA4 Edge Function and the cortiq_ga4_report MCP tool go through ga4Client().
//
// - The property comes from ga4_connections (bound by ga4-oauth after a server-side check), never from input or
//   sites.ga_property_id. There is no service-account path: no connection = ga4_not_connected.
// - The sealed refresh token (ga4_tokens) is opened with GA4_TOKEN_KEY and exchanged for an access token, cached
//   per isolate until 60 s before expiry. The cache key includes the sealed token, so a reconnect never reuses an
//   access token from another Google account.
// - invalid_grant on refresh, or 403 on the property, marks the connection needs_reconnect. No fallback.
// - Google error bodies are logged as a status only and never returned.
// deno-lint-ignore-file no-explicit-any
import { GA4_PURPOSE, open } from './secret-box.ts';
import { tokenErrorCode } from './ga4-oauth.ts';

export type Ga4ErrorCode = 'ga4_not_configured' | 'ga4_not_connected' | 'ga4_needs_reconnect' | 'ga4_api_error';
const STATUS: Record<Ga4ErrorCode, number> = {
  ga4_not_configured: 503, ga4_not_connected: 409, ga4_needs_reconnect: 409, ga4_api_error: 502,
};

export class Ga4Error extends Error {
  code: Ga4ErrorCode;
  status: number;
  constructor(code: Ga4ErrorCode) {
    super(code);
    this.code = code;
    this.status = STATUS[code];
  }
}

export interface Ga4Metadata { dimensions: string[]; metrics: string[] }
export interface Ga4Client {
  propertyId: string;
  runReport(body: Record<string, unknown>): Promise<any>;
  runRealtimeReport(body: Record<string, unknown>): Promise<any>;
  getMetadata(): Promise<Ga4Metadata>;
}
export interface Ga4Deps {
  fetch?: typeof fetch;
  keys?: Record<string, string>;
  clientId?: string;
  clientSecret?: string;
  now?: () => number;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATA_API = 'https://analyticsdata.googleapis.com/v1beta';
const TIMEOUT_MS = 20_000;
const METADATA_TTL_MS = 60 * 60 * 1000;

const tokenCache = new Map<string, { token: string; exp: number }>();
const metadataCache = new Map<string, { value: Ga4Metadata; exp: number }>();
export function _resetGa4CachesForTests() { tokenCache.clear(); metadataCache.clear(); }

const env = (k: string) => (globalThis as any).Deno?.env?.get(k) ?? '';

async function call(deps: Ga4Deps, url: string, init: RequestInit): Promise<Response> {
  const f = deps.fetch ?? fetch;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await f(url, { ...init, signal: ctrl.signal });
  } catch {
    throw new Ga4Error('ga4_api_error');
  } finally {
    clearTimeout(t);
  }
}

async function markNeedsReconnect(svc: any, siteId: string, reason: 'invalid_grant' | 'property_forbidden') {
  await svc.from('ga4_connections')
    .update({ status: 'needs_reconnect', last_error: reason, updated_at: new Date().toISOString() })
    .eq('site_id', siteId);
}

/** Refresh-token grant. Throws Ga4Error('ga4_needs_reconnect') on invalid_grant, else ga4_api_error. */
export async function exchangeRefreshToken(refreshToken: string, deps: Ga4Deps = {}): Promise<{ accessToken: string; expiresIn: number }> {
  const res = await call(deps, TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: deps.clientId ?? env('GOOGLE_CLIENT_ID'),
      client_secret: deps.clientSecret ?? env('GOOGLE_CLIENT_SECRET'),
    }).toString(),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    console.warn('ga4 token refresh failed', res.status);
    throw new Ga4Error(tokenErrorCode(body) === 'invalid_grant' ? 'ga4_needs_reconnect' : 'ga4_api_error');
  }
  if (typeof body?.access_token !== 'string') throw new Ga4Error('ga4_api_error');
  return { accessToken: body.access_token, expiresIn: Number(body.expires_in) || 3600 };
}

export async function ga4Client(svc: any, siteId: string, deps: Ga4Deps = {}): Promise<Ga4Client> {
  const now = deps.now ?? Date.now;
  const { data: conn } = await svc.from('ga4_connections').select('status, property_id').eq('site_id', siteId).maybeSingle();
  if (!conn || conn.status === 'pending_property' || !conn.property_id) throw new Ga4Error('ga4_not_connected');
  if (conn.status !== 'connected') throw new Ga4Error('ga4_needs_reconnect');
  const propertyId: string = conn.property_id;

  const { data: tok } = await svc.from('ga4_tokens').select('refresh_token_sealed').eq('site_id', siteId).maybeSingle();
  if (!tok?.refresh_token_sealed) throw new Ga4Error('ga4_not_connected');
  const keys = deps.keys ?? { GA4_TOKEN_KEY: env('GA4_TOKEN_KEY') };
  const clientId = deps.clientId ?? env('GOOGLE_CLIENT_ID');
  if (!keys.GA4_TOKEN_KEY || !clientId) throw new Ga4Error('ga4_not_configured');

  const cacheKey = `${siteId}|${tok.refresh_token_sealed}`;
  let cached = tokenCache.get(cacheKey);
  if (!cached || cached.exp <= now()) {
    let refresh: string;
    try {
      refresh = await open(tok.refresh_token_sealed, GA4_PURPOSE, keys);
    } catch {
      throw new Ga4Error('ga4_not_configured');
    }
    try {
      const { accessToken, expiresIn } = await exchangeRefreshToken(refresh, { ...deps, clientId });
      cached = { token: accessToken, exp: now() + (expiresIn - 60) * 1000 };
      tokenCache.set(cacheKey, cached);
    } catch (e) {
      if (e instanceof Ga4Error && e.code === 'ga4_needs_reconnect') await markNeedsReconnect(svc, siteId, 'invalid_grant');
      throw e;
    }
  }
  const accessToken = cached.token;

  async function google(method: 'GET' | 'POST', path: string, body?: unknown) {
    const res = await call(deps, `${DATA_API}/properties/${propertyId}${path}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 403) {
      await markNeedsReconnect(svc, siteId, 'property_forbidden');
      throw new Ga4Error('ga4_needs_reconnect');
    }
    if (res.status === 401) tokenCache.delete(cacheKey);
    if (!res.ok) {
      console.warn('ga4 api error', path.split('?')[0], res.status);
      throw new Ga4Error('ga4_api_error');
    }
    return res.json();
  }

  return {
    propertyId,
    runReport: (body) => google('POST', ':runReport', body),
    runRealtimeReport: (body) => google('POST', ':runRealtimeReport', body),
    async getMetadata() {
      const hit = metadataCache.get(propertyId);
      if (hit && hit.exp > now()) return hit.value;
      const json = await google('GET', '/metadata');
      const names = (xs: any) => (Array.isArray(xs) ? xs.map((x: any) => x?.apiName).filter((n: unknown) => typeof n === 'string') : []);
      const value = { dimensions: names(json?.dimensions), metrics: names(json?.metrics) };
      metadataCache.set(propertyId, { value, exp: now() + METADATA_TTL_MS });
      return value;
    },
  };
}

export function ga4ErrorResponse(e: unknown, headers: Record<string, string>): Response {
  const known = e instanceof Ga4Error;
  if (!known) console.error('ga4 function error', e instanceof Error ? e.name : typeof e);
  return new Response(JSON.stringify({ error: known ? e.code : 'internal_error' }), {
    status: known ? e.status : 500,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}
```

- [ ] **Step 4: Run the test**

Run: `node --test tests/foundation/ga4-client.test.mjs`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/ga4.ts tests/foundation/ga4-client.test.mjs
git commit -m "feat(ga4): shared OAuth GA4 client with needs_reconnect and no fallback"
```

---

### Task 5: `delete()` in the test harness

**Files:**
- Modify: `tests/foundation/edge-harness.mjs:89-91` (inside `mockDatabase`)
- Test: covered by Task 6 (`disconnect`); run the full suite to show nothing else changes

- [ ] **Step 1: Add the chain method**

In `mockDatabase`, after the `upsert(payload) { … }` line add:

```js
        delete() { operation.type = 'delete'; return query; },
```

- [ ] **Step 2: Run the suite**

Run: `npm run -s test:foundation`
Expected: same pass count as before the change, no failures.

- [ ] **Step 3: Commit**

```bash
git add tests/foundation/edge-harness.mjs
git commit -m "test(harness): mockDatabase supports delete()"
```

---

### Task 6: `ga4-oauth` Edge Function

**Files:**
- Create: `supabase/functions/ga4-oauth/index.ts`
- Modify: `supabase/config.toml` (add `[functions.ga4-oauth]` + `verify_jwt = false` after the `google-ads-oauth` block)
- Test: `tests/foundation/ga4-oauth.test.mjs`

**Actions** (POST JSON `{action, …}`, user JWT required in code):

| action | input | who | result |
|---|---|---|---|
| `start` | `site_id` | owner | `{url}`; stores nonce + PKCE verifier (10 min) |
| `callback` | `code`, `state` | owner who started it | `{connection}`; status `pending_property` with the account's properties |
| `properties` | `site_id` | owner | `{connection}` with a fresh property list |
| `select_property` | `site_id`, `property_id` | owner | `{connection}` status `connected`, `verified_at` now; property re-checked on a fresh list |
| `check` | `site_id` | site member (`requireSiteAccess`) | `{status, property_name, verified_at, metadata_ok}`; makes a live `getMetadata` call |
| `disconnect` | `site_id` | owner | `{ok:true}`; revoke at Google (best effort), delete token + connection |

Fixed error codes:
- 401 `unauthorized`.
- 400: `bad_request`, `state_<reason>`, `state_replayed`, `scope_mismatch`, `no_refresh_token`.
- 403: `forbidden`, `owner_only`, `property_not_accessible`.
- 409: `ga4_not_connected`, `ga4_needs_reconnect`.
- 502 `google_error`; 503 `not_configured`.

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-oauth.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { GA4_PURPOSE, seal, signState } from '../../supabase/functions/_shared/secret-box.ts';
import { GA4_SCOPE } from '../../supabase/functions/_shared/ga4-oauth.ts';

const key = Buffer.alloc(32, 3).toString('base64');
const site = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const member = '44444444-4444-4444-8444-444444444444';
const configured = { GA4_TOKEN_KEY: key, GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', FRONTEND_URL: 'https://cortiq.se',
  SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
const SUMMARIES = { accountSummaries: [{ displayName: 'Acct', propertySummaries: [
  { property: 'properties/123456789', displayName: 'Synthetic A' }] }] };

// db: service-role mock. siteOwner decides sites.user_id; nonce decides what consume_ga4_oauth_nonce returns.
function setup({ user = owner, siteOwner = owner, nonce = 'verifier', sealed = null, google = [] } = {}) {
  const rpcCalls = [];
  const db = mockDatabase((op) => {
    if (op.table === 'sites') return { data: { id: site, user_id: siteOwner }, error: null };
    if (op.table === 'ga4_tokens' && op.type === 'select') return { data: sealed ? { refresh_token_sealed: sealed } : null, error: null };
    if (op.table === 'ga4_connections' && op.type === 'select') return { data: { site_id: site, status: 'pending_property', accessible_properties: [] }, error: null };
    return { data: null, error: null };
  }, async (fn, args) => { rpcCalls.push([fn, args]); return { data: nonce, error: null }; });
  db.client.auth = { getUser: async () => ({ data: { user: user ? { id: user } : null }, error: null }) };
  const outbound = [];
  const fetch = async (url, init) => {
    outbound.push({ url: String(url), init });
    for (const [m, r] of google) if (String(url).includes(m)) return r(init);
    throw new Error(`unexpected ${url}`);
  };
  return { db, rpcCalls, outbound, fetch };
}

function load(s, env = configured) {
  // requireSiteAccess uses a user-JWT client: the harness returns the same mock, sites row → access granted unless 403 test.
  return loadEdge('ga4-oauth', s.db.client, { env, fetch: s.fetch });
}
const post = (body, auth = 'Bearer jwt') => new Request('https://example.test/ga4-oauth', {
  method: 'POST', headers: auth ? { Authorization: auth, 'Content-Type': 'application/json' } : {}, body: JSON.stringify(body),
});
const ok = (b) => new Response(JSON.stringify(b), { status: 200 });

test('401 without a bearer, before any read', async () => {
  const s = setup();
  const res = await load(s)(post({ action: 'start', site_id: site }, ''));
  assert.equal(res.status, 401);
  assert.equal(s.db.calls.length, 0);
});

test('fails closed (503) without GA4_TOKEN_KEY or client credentials', async () => {
  for (const missing of ['GA4_TOKEN_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    const s = setup();
    const res = await load(s, { ...configured, [missing]: '' })(post({ action: 'start', site_id: site }));
    assert.equal(res.status, 503, missing);
    assert.deepEqual(await res.json(), { error: 'not_configured' });
  }
});

test('start: owner only; stores a nonce with a PKCE verifier and returns a PKCE consent URL', async () => {
  const notOwner = setup({ user: member });
  assert.equal((await load(notOwner)(post({ action: 'start', site_id: site }))).status, 403);

  const s = setup();
  const res = await load(s)(post({ action: 'start', site_id: site }));
  assert.equal(res.status, 200);
  const url = new URL((await res.json()).url);
  assert.equal(url.searchParams.get('scope'), GA4_SCOPE);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://cortiq.se/auth/ga4-callback');
  const ins = s.db.calls.find((c) => c.table === 'ga4_oauth_nonces' && c.type === 'insert');
  assert.ok(ins.payload.code_verifier.length >= 43);
  assert.equal(ins.payload.user_id, owner);
  assert.ok(!url.toString().includes(ins.payload.code_verifier), 'verifier never leaves the server');
});

test('callback: forged, expired or other-user state is refused with no Google call', async () => {
  const { state } = await signState({ siteId: site, userId: member }, GA4_PURPOSE, key);
  const s = setup();
  const res = await load(s)(post({ action: 'callback', code: 'c', state }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'state_user' });
  assert.equal(s.outbound.length, 0);
});

test('callback: a replayed state (nonce already used) is refused before the code exchange', async () => {
  const { state } = await signState({ siteId: site, userId: owner }, GA4_PURPOSE, key);
  const s = setup({ nonce: null });
  const res = await load(s)(post({ action: 'callback', code: 'c', state }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'state_replayed' });
  assert.equal(s.rpcCalls[0][0], 'consume_ga4_oauth_nonce');
  assert.equal(s.outbound.length, 0);
});

test('callback: a broader granted scope is rejected and the token revoked', async () => {
  const { state } = await signState({ siteId: site, userId: owner }, GA4_PURPOSE, key);
  const s = setup({ google: [
    ['/token', () => ok({ access_token: 'at', refresh_token: '1//r', scope: `${GA4_SCOPE} https://www.googleapis.com/auth/analytics.edit` })],
    ['/revoke', () => ok({})],
  ] });
  const res = await load(s)(post({ action: 'callback', code: 'c', state }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'scope_mismatch' });
  assert.ok(s.outbound.some((o) => o.url.includes('/revoke')));
  assert.ok(!s.db.calls.some((c) => c.table === 'ga4_tokens' && c.type !== 'select'));
});

test('callback: exchanges with the PKCE verifier, seals the token and stores the property list', async () => {
  const { state } = await signState({ siteId: site, userId: owner }, GA4_PURPOSE, key);
  const s = setup({ google: [
    ['/token', () => ok({ access_token: 'at', refresh_token: '1//refresh-secret', scope: GA4_SCOPE, expires_in: 3600 })],
    ['accountSummaries', () => ok(SUMMARIES)],
  ] });
  const res = await load(s)(post({ action: 'callback', code: 'the-code', state }));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes('refresh-secret') && !text.includes('"at"'));
  const exchange = new URLSearchParams(s.outbound[0].init.body);
  assert.equal(exchange.get('code_verifier'), 'verifier');
  assert.equal(exchange.get('redirect_uri'), 'https://cortiq.se/auth/ga4-callback');
  const tok = s.db.calls.find((c) => c.table === 'ga4_tokens' && c.type === 'upsert');
  assert.match(tok.payload.refresh_token_sealed, /^v1:/);
  const conn = s.db.calls.find((c) => c.table === 'ga4_connections' && c.type === 'upsert');
  assert.equal(conn.payload.status, 'pending_property');
  assert.equal(conn.payload.property_id, null);
  assert.deepEqual(conn.payload.accessible_properties.map((p) => p.property_id), ['123456789']);
});

test('select_property: a property not in a fresh accountSummaries list is refused', async () => {
  const sealed = await seal('1//r', GA4_PURPOSE, { GA4_TOKEN_KEY: key });
  const s = setup({ sealed, google: [
    ['/token', () => ok({ access_token: 'at', expires_in: 3600 })],
    ['accountSummaries', () => ok(SUMMARIES)],
  ] });
  const res = await load(s)(post({ action: 'select_property', site_id: site, property_id: '999999999' }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'property_not_accessible' });
  assert.ok(!s.db.calls.some((c) => c.table === 'ga4_connections' && c.type === 'update' && c.payload.status === 'connected'));
});

test('select_property: a listed property is bound and verified', async () => {
  const sealed = await seal('1//r', GA4_PURPOSE, { GA4_TOKEN_KEY: key });
  const s = setup({ sealed, google: [
    ['/token', () => ok({ access_token: 'at', expires_in: 3600 })],
    ['accountSummaries', () => ok(SUMMARIES)],
  ] });
  const res = await load(s)(post({ action: 'select_property', site_id: site, property_id: '123456789' }));
  assert.equal(res.status, 200);
  const upd = s.db.calls.find((c) => c.table === 'ga4_connections' && c.type === 'update');
  assert.equal(upd.payload.status, 'connected');
  assert.equal(upd.payload.property_id, '123456789');
  assert.equal(upd.payload.property_name, 'Synthetic A');
  assert.ok(upd.payload.verified_at);
});

test('select_property: a non-numeric property id is a 400 with no Google call', async () => {
  const s = setup();
  const res = await load(s)(post({ action: 'select_property', site_id: site, property_id: 'properties/1' }));
  assert.equal(res.status, 400);
  assert.equal(s.outbound.length, 0);
});

test('disconnect: owner only; revokes and deletes token and connection', async () => {
  const sealed = await seal('1//r', GA4_PURPOSE, { GA4_TOKEN_KEY: key });
  const s = setup({ sealed, google: [['/revoke', () => ok({})]] });
  const res = await load(s)(post({ action: 'disconnect', site_id: site }));
  assert.equal(res.status, 200);
  assert.ok(s.outbound.some((o) => o.url.startsWith('https://oauth2.googleapis.com/revoke')));
  for (const t of ['ga4_tokens', 'ga4_connections']) {
    assert.ok(s.db.calls.some((c) => c.table === t && c.type === 'delete' && c.filters[0][1] === site), t);
  }
});

test('Google errors never reach the response body', async () => {
  const { state } = await signState({ siteId: site, userId: owner }, GA4_PURPOSE, key);
  const s = setup({ google: [['/token', () => new Response('{"error":"internal detail xyz"}', { status: 500 })]] });
  const res = await load(s)(post({ action: 'callback', code: 'c', state }));
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'google_error' });
});

test('config.toml registers ga4-oauth with in-code auth', () => {
  const toml = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[functions\.ga4-oauth\]\s*\nverify_jwt\s*=\s*false/);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-oauth.test.mjs`
Expected: FAIL (function missing).

- [ ] **Step 3: Implement `supabase/functions/ga4-oauth/index.ts`**

```ts
// ga4-oauth - connect a site to Google Analytics 4 through the site owner's own Google sign-in.
//
// Actions (POST JSON; the caller's Supabase JWT is checked in code, verify_jwt is off in config.toml):
//   start            {site_id}              -> {url}         consent URL; nonce + PKCE verifier stored for 10 min
//   callback         {code, state}          -> {connection}  state checked, nonce consumed once, code exchanged
//                                                            with PKCE, scope must be exactly analytics.readonly,
//                                                            refresh token sealed, property list stored
//   properties       {site_id}              -> {connection}  fresh property list
//   select_property  {site_id, property_id} -> {connection}  bound only if a fresh accountSummaries call made with
//                                                            the owner's token lists it
//   check            {site_id}              -> status        live metadata call (site members may run it)
//   disconnect       {site_id}              -> {ok}          revoke at Google (best effort), delete rows
//
// Only the owner (sites.user_id) may change the connection. The refresh token is sealed with GA4_TOKEN_KEY into
// ga4_tokens (service role only). Responses carry fixed error codes, never a token or a Google error body.
// deno-lint-ignore-file no-explicit-any
import { createClient } from '../_shared/supabase.ts';
import { requireSiteAccess } from '../_shared/site-access.ts';
import { GA4_PURPOSE, open, seal, signState, verifyState } from '../_shared/secret-box.ts';
import {
  buildGa4AuthorizeUrl, type Ga4Property, ga4RedirectUri, parseAccountSummaries, pkcePair, scopeIsExact,
} from '../_shared/ga4-oauth.ts';
import { exchangeRefreshToken, Ga4Error, ga4Client } from '../_shared/ga4.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROPERTY = /^[0-9]{1,20}$/;
const PUBLIC_COLUMNS =
  'site_id, status, property_id, property_name, account_name, accessible_properties, verified_at, last_error, connected_at, updated_at';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SUMMARIES_URL = 'https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200';

class HttpError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

async function google(url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new HttpError(502, 'google_error');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    console.warn('ga4-oauth google call failed', new URL(url).pathname, res.status);
    throw new HttpError(502, 'google_error');
  }
  return body;
}

async function listProperties(accessToken: string): Promise<Ga4Property[]> {
  return parseAccountSummaries(await google(SUMMARIES_URL, { headers: { Authorization: `Bearer ${accessToken}` } }));
}

async function revoke(token: string) {
  try {
    await fetch(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, { method: 'POST' });
  } catch { /* best effort */ }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'bad_request' }, 405);
  try {
    const authorization = req.headers.get('Authorization') ?? '';
    const bearer = authorization.replace(/^Bearer\s+/i, '');
    if (!bearer) return json({ error: 'unauthorized' }, 401);

    const tokenKey = Deno.env.get('GA4_TOKEN_KEY') ?? '';
    const clientId = Deno.env.get('GOOGLE_CLIENT_ID') ?? '';
    const clientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '';
    let keyOk = false;
    try { keyOk = atob(tokenKey).length === 32; } catch { keyOk = false; }
    if (!keyOk || !clientId || !clientSecret) return json({ error: 'not_configured' }, 503);

    const url = Deno.env.get('SUPABASE_URL')!;
    const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: { user } } = await svc.auth.getUser(bearer);
    if (!user) return json({ error: 'unauthorized' }, 401);

    const body = await req.json().catch(() => ({}));
    const action = body?.action;
    const redirectUri = ga4RedirectUri(Deno.env.get('FRONTEND_URL'));

    const requireOwner = async (siteId: unknown): Promise<string> => {
      if (typeof siteId !== 'string' || !UUID.test(siteId)) throw new HttpError(400, 'bad_request');
      const { data: site } = await svc.from('sites').select('id, user_id').eq('id', siteId).maybeSingle();
      if (!site) throw new HttpError(403, 'forbidden');
      if (site.user_id !== user.id) throw new HttpError(403, 'owner_only');
      return siteId;
    };
    const accessTokenFor = async (siteId: string): Promise<string> => {
      const { data: tok } = await svc.from('ga4_tokens').select('refresh_token_sealed').eq('site_id', siteId).maybeSingle();
      if (!tok) throw new Ga4Error('ga4_not_connected');
      const refresh = await open(tok.refresh_token_sealed, GA4_PURPOSE, { GA4_TOKEN_KEY: tokenKey });
      try {
        return (await exchangeRefreshToken(refresh, { clientId, clientSecret })).accessToken;
      } catch (e) {
        if (e instanceof Ga4Error && e.code === 'ga4_needs_reconnect') {
          await svc.from('ga4_connections').update({ status: 'needs_reconnect', last_error: 'invalid_grant', updated_at: new Date().toISOString() }).eq('site_id', siteId);
        }
        throw e;
      }
    };
    const readConnection = async (siteId: string) =>
      (await svc.from('ga4_connections').select(PUBLIC_COLUMNS).eq('site_id', siteId).maybeSingle()).data ?? null;

    switch (action) {
      case 'start': {
        const siteId = await requireOwner(body.site_id);
        const { state, nonce } = await signState({ siteId, userId: user.id }, GA4_PURPOSE, tokenKey);
        const { verifier, challenge } = await pkcePair();
        const { error } = await svc.from('ga4_oauth_nonces').insert({
          nonce, site_id: siteId, user_id: user.id, code_verifier: verifier,
          expires_at: new Date(Date.now() + GA4_PURPOSE.stateTtlSeconds * 1000).toISOString(),
        });
        if (error) throw new HttpError(500, 'internal_error');
        return json({ url: buildGa4AuthorizeUrl(clientId, redirectUri, state, challenge) });
      }

      case 'callback': {
        const check = await verifyState(body.state, user.id, GA4_PURPOSE, tokenKey);
        if (!check.ok) return json({ error: `state_${check.reason}` }, 400);
        const { siteId, nonce } = check.state;
        const { data: verifier } = await svc.rpc('consume_ga4_oauth_nonce', { p_nonce: nonce, p_user: user.id, p_site: siteId });
        if (typeof verifier !== 'string' || !verifier) return json({ error: 'state_replayed' }, 400);
        await requireOwner(siteId);
        if (typeof body.code !== 'string' || !body.code || body.code.length > 2048) return json({ error: 'bad_request' }, 400);

        const tokens = await google(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code', code: body.code, redirect_uri: redirectUri,
            client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
          }).toString(),
        });
        if (!scopeIsExact(tokens?.scope)) {
          await revoke(tokens?.refresh_token || tokens?.access_token || '');
          return json({ error: 'scope_mismatch' }, 400);
        }
        if (typeof tokens?.refresh_token !== 'string') return json({ error: 'no_refresh_token' }, 400);

        const properties = await listProperties(tokens.access_token);
        const now = new Date().toISOString();
        const sealed = await seal(tokens.refresh_token, GA4_PURPOSE, { GA4_TOKEN_KEY: tokenKey });
        await svc.from('ga4_tokens').upsert({ site_id: siteId, refresh_token_sealed: sealed, updated_at: now });
        await svc.from('ga4_connections').upsert({
          site_id: siteId, status: 'pending_property', property_id: null, property_name: null, account_name: null,
          accessible_properties: properties, scope: tokens.scope, verified_at: null, last_error: null,
          connected_by: user.id, connected_at: now, updated_at: now,
        });
        return json({ connection: await readConnection(siteId) });
      }

      case 'properties': {
        const siteId = await requireOwner(body.site_id);
        const properties = await listProperties(await accessTokenFor(siteId));
        await svc.from('ga4_connections').update({ accessible_properties: properties, updated_at: new Date().toISOString() }).eq('site_id', siteId);
        return json({ connection: await readConnection(siteId) });
      }

      case 'select_property': {
        const siteId = await requireOwner(body.site_id);
        const propertyId = body.property_id;
        if (typeof propertyId !== 'string' || !PROPERTY.test(propertyId)) return json({ error: 'bad_request' }, 400);
        const properties = await listProperties(await accessTokenFor(siteId));
        const picked = properties.find((p) => p.property_id === propertyId);
        if (!picked) return json({ error: 'property_not_accessible' }, 403);
        const now = new Date().toISOString();
        await svc.from('ga4_connections').update({
          status: 'connected', property_id: picked.property_id, property_name: picked.property_name,
          account_name: picked.account_name, accessible_properties: properties, verified_at: now,
          last_error: null, updated_at: now,
        }).eq('site_id', siteId);
        return json({ connection: await readConnection(siteId) });
      }

      case 'check': {
        const access = await requireSiteAccess(
          createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authorization } } }),
          authorization, body.site_id,
        );
        if (!access.ok) return json({ error: access.status === 401 ? 'unauthorized' : access.status === 400 ? 'bad_request' : 'forbidden' }, access.status);
        const conn = await readConnection(body.site_id);
        let metadataOk = false;
        try {
          await (await ga4Client(svc, body.site_id)).getMetadata();
          metadataOk = true;
        } catch (e) {
          if (!(e instanceof Ga4Error)) throw e;
        }
        const fresh = await readConnection(body.site_id);
        return json({
          status: fresh?.status ?? 'not_connected', property_name: fresh?.property_name ?? null,
          verified_at: fresh?.verified_at ?? conn?.verified_at ?? null, metadata_ok: metadataOk,
        });
      }

      case 'disconnect': {
        const siteId = await requireOwner(body.site_id);
        const { data: tok } = await svc.from('ga4_tokens').select('refresh_token_sealed').eq('site_id', siteId).maybeSingle();
        if (tok?.refresh_token_sealed) {
          try {
            await revoke(await open(tok.refresh_token_sealed, GA4_PURPOSE, { GA4_TOKEN_KEY: tokenKey }));
          } catch { /* a token we cannot open is still deleted */ }
        }
        await svc.from('ga4_tokens').delete().eq('site_id', siteId);
        await svc.from('ga4_connections').delete().eq('site_id', siteId);
        return json({ ok: true });
      }

      default:
        return json({ error: 'bad_request' }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code }, e.status);
    if (e instanceof Ga4Error) return json({ error: e.code }, e.status);
    console.error('ga4-oauth error', e instanceof Error ? e.name : typeof e);
    return json({ error: 'internal_error' }, 500);
  }
});
```

If `loadEdge` registers handlers through `serve` from `http/server` and not `Deno.serve`, switch to
`import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'` and `serve(async (req) => …)`. Use whichever
form `google-ads-oauth/index.ts` uses (check its last lines), so the harness picks up the handler.

- [ ] **Step 4: Add the config block** to `supabase/config.toml`, directly after `[functions.google-ads-oauth]`:

```toml
[functions.ga4-oauth]
verify_jwt = false
```

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/ga4-oauth.test.mjs tests/foundation/ga4-client.test.mjs tests/foundation/supabase-js-pin.test.mjs`
Expected: PASS for all.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/ga4-oauth/index.ts supabase/config.toml tests/foundation/ga4-oauth.test.mjs
git commit -m "feat(ga4): ga4-oauth function with PKCE, single-use state and server-checked property"
```

---

### Task 7: Frontend — connect, pick property, readiness

**Files:**
- Create: `src/hooks/useGa4Connection.ts`, `src/pages/auth/Ga4CallbackPage.tsx`
- Modify: `src/App.tsx:84` (route), `src/components/dashboard/GoogleAnalyticsIntegration.tsx`,
  `src/hooks/useAcquisitionReadiness.ts:43,61`, `src/components/dashboard/setup/acquisitionSteps.tsx` (`ga4Steps`)
- Test: `tests/foundation/ga4-frontend.test.mjs`

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-frontend.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('the callback route is registered and exchanges the code once', () => {
  assert.match(read('src/App.tsx'), /path="\/auth\/ga4-callback"/);
  const page = read('src/pages/auth/Ga4CallbackPage.tsx');
  assert.match(page, /started\.current/);
  assert.match(page, /ga4OAuth[^(]*\('callback'/);
});

test('the GA4 settings card no longer lets anyone type a property id', () => {
  const card = read('src/components/dashboard/GoogleAnalyticsIntegration.tsx');
  assert.doesNotMatch(card, /ga_property_id/);
  assert.match(card, /select_property/);
});

test('readiness and setup copy use the OAuth connection, not the service account', () => {
  assert.doesNotMatch(read('src/hooks/useAcquisitionReadiness.ts'), /ga_property_id/);
  assert.match(read('src/hooks/useAcquisitionReadiness.ts'), /ga4_connections/);
  const steps = read('src/components/dashboard/setup/acquisitionSteps.tsx');
  assert.doesNotMatch(steps, /service account|iam\.gserviceaccount\.com|email support/i);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-frontend.test.mjs`
Expected: FAIL (files missing).

- [ ] **Step 3: Create `src/hooks/useGa4Connection.ts`**

```ts
import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

// A site's GA4 connection. The row is owner-readable through RLS (ga4_connections); the refresh token lives in
// ga4_tokens, which the browser cannot read. All changes go through the ga4-oauth Edge Function.

export interface Ga4Property { property_id: string; property_name: string | null; account_name: string | null }
export interface Ga4Connection {
  site_id: string;
  status: 'pending_property' | 'connected' | 'needs_reconnect';
  property_id: string | null;
  property_name: string | null;
  account_name: string | null;
  accessible_properties: Ga4Property[];
  verified_at: string | null;
  last_error: 'invalid_grant' | 'property_forbidden' | 'property_not_accessible' | null;
  connected_at: string;
  updated_at: string;
}

type Action = 'start' | 'callback' | 'properties' | 'select_property' | 'check' | 'disconnect';

export async function ga4OAuth<T = any>(action: Action, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('ga4-oauth', { body: { action, ...body } });
  if (error) {
    let message = error.message;
    try {
      const payload = await (error as any).context?.json?.();
      if (payload?.error) message = payload.error;
    } catch { /* keep the generic message */ }
    throw new Error(message);
  }
  return data as T;
}

export const GA4_ERROR_TEXT: Record<string, string> = {
  ga4_not_connected: 'Google Analytics is not connected for this site. Connect it in Settings → Integrations.',
  ga4_needs_reconnect: 'Google Analytics access has expired or was removed. Reconnect it in Settings → Integrations.',
  property_not_accessible: 'Your Google account cannot read that property.',
  scope_mismatch: 'Grant read-only Analytics access only, then try again.',
  owner_only: 'Only the site owner can change the Google Analytics connection.',
};

export function useGa4Connection(siteId: string | undefined) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['ga4-connection', siteId],
    enabled: !!siteId,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('ga4_connections').select('*').eq('site_id', siteId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as Ga4Connection | null;
    },
  });
  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['ga4-connection', siteId] });
    qc.invalidateQueries({ queryKey: ['acquisition-readiness'] });
  }, [qc, siteId]);
  return { ...query, connection: query.data ?? null, refresh };
}
```

- [ ] **Step 4: Create `src/pages/auth/Ga4CallbackPage.tsx`**

Copy `GoogleAdsCallbackPage.tsx` with these changes:
- Import `ga4OAuth`, `GA4_ERROR_TEXT` and `type Ga4Connection` from `@/hooks/useGa4Connection`.
- Use `const RETURN_TABS = new Set(['integrations', 'kpi', 'traffic-sources']);` and the sessionStorage key
  `cortiq_ga4_return_tab`.
- Change the header comment to: "Google redirects here after the GA4 consent screen. The code and the signed state
  go to ga4-oauth, which checks the state, uses its nonce once, seals the refresh token server-side and lists the
  properties this Google account can read."
- The call and success message:

```tsx
    ga4OAuth<{ connection: Ga4Connection | null }>('callback', { code, state })
      .then(({ connection }) => {
        const n = connection?.accessible_properties?.length ?? 0;
        setStatus('success');
        setMessage(n === 0
          ? 'Connected, but this Google account cannot read any GA4 property. Redirecting...'
          : `Connected. ${n} ${n === 1 ? 'property' : 'properties'} found; pick the one this site reports on. Redirecting...`);
        setTimeout(back, 2000);
      })
      .catch((err: unknown) => {
        const code = err instanceof Error ? err.message : '';
        setStatus('error');
        setMessage(GA4_ERROR_TEXT[code] ?? 'Connection failed');
        setTimeout(back, 5000);
      });
```

- The loading text is `Connecting Google Analytics...`.

- [ ] **Step 5: Register the route** in `src/App.tsx`. Add the import next to line 24 and the route next to line 84:

```tsx
import Ga4CallbackPage from "./pages/auth/Ga4CallbackPage";
```
```tsx
              <Route path="/auth/ga4-callback" element={<Ga4CallbackPage />} />
```

- [ ] **Step 6: Rework `GoogleAnalyticsIntegration.tsx`**

- Remove the `propertyId` state, its input field, the `ga_property_id` key in the `sites` update and the
  `ga_property_id_locked` toast.
- Keep the measurement id (`ga_measurement_id`), `ga_integration_enabled`, `ga_sync_events` and
  `ga_enhanced_ecommerce`: they control the tag, not API access.
- Add a "Data access" section driven by `useGa4Connection(site.id)`:

```tsx
const { connection, refresh } = useGa4Connection(site.id);
const [busy, setBusy] = useState(false);
const run = async (fn: () => Promise<unknown>) => {
  setBusy(true);
  try { await fn(); refresh(); }
  catch (e) { toast({ title: 'Google Analytics', description: GA4_ERROR_TEXT[(e as Error).message] ?? 'Something went wrong', variant: 'destructive' }); }
  finally { setBusy(false); }
};
const connect = () => run(async () => {
  try { sessionStorage.setItem('cortiq_ga4_return_tab', 'integrations'); } catch { /* optional */ }
  const { url } = await ga4OAuth<{ url: string }>('start', { site_id: site.id });
  window.location.assign(url);
});
```

Rendering:
- `!connection` → a "Connect Google Analytics" button (`connect`) and the line "Read-only access to the GA4
  properties your Google account can see. You pick one property for this site."
- `status === 'pending_property'` → a `<Select>` of `connection.accessible_properties`, labelled
  `${account_name} › ${property_name} (${property_id})`. On change:
  `run(() => ga4OAuth('select_property', { site_id: site.id, property_id }))`. Also a "Refresh list" button:
  `run(() => ga4OAuth('properties', { site_id: site.id }))`.
- `status === 'connected'` → `Connected to {property_name} ({property_id}), verified {date}`, plus "Change property"
  (calls `properties`, which keeps the status and shows the select) and "Disconnect":
  `run(() => ga4OAuth('disconnect', { site_id: site.id }))`.
- `status === 'needs_reconnect'` → the warning `GA4_ERROR_TEXT.ga4_needs_reconnect` and a "Reconnect" button (`connect`).
- The test button calls `ga4OAuth('check', { site_id: site.id })` and shows `metadata_ok ? 'GA4 responded' :
  GA4_ERROR_TEXT[status === 'needs_reconnect' ? 'ga4_needs_reconnect' : 'ga4_not_connected']`. It replaces the old
  `ga4-import` test invocation.
- The connect, select and disconnect controls render only when `site.user_id === currentUser.id`. Members see the
  status line only.

"Change property": `properties` refreshes the list without changing status. For a connected site, show the select
when the user clicks "Change property" (local state `changing`). Selecting runs `select_property`, which re-verifies.

- [ ] **Step 7: Readiness and setup copy**

`useAcquisitionReadiness.ts`:
- Drop `ga_property_id` from the select on line 43.
- Add a second query in the same `queryFn`:

```ts
const { data: ga4 } = await (supabase as any).from('ga4_connections').select('status').eq('site_id', siteId).maybeSingle();
```
- Line 61 becomes:

```ts
        ga4Connected: s.ga_integration_enabled === true && ga4?.status === 'connected',
```

`acquisitionSteps.tsx` `ga4Steps`:
- Replace the `ga4-property` and `ga4-access` steps with one step, `ga4-connect`, titled "Connect Google Analytics".
- Body: "Settings → Integrations → Google Analytics → Connect. Sign in with a Google account that can read the
  property, then pick the property for this site. CortIQ gets read-only access and can be disconnected at any time."
- Remove every mention of the service-account email and of emailing support.

- [ ] **Step 8: Run tests, typecheck, build**

Run: `node --test tests/foundation/ga4-frontend.test.mjs && npx tsc --noEmit -p tsconfig.app.json && npm run build`
Expected: test PASS; tsc shows no new errors in the touched files (the build skips tsc, so run it explicitly); the
build succeeds.

- [ ] **Step 9: Commit**

```bash
git add src/hooks/useGa4Connection.ts src/pages/auth/Ga4CallbackPage.tsx src/App.tsx \
  src/components/dashboard/GoogleAnalyticsIntegration.tsx src/hooks/useAcquisitionReadiness.ts \
  src/components/dashboard/setup/acquisitionSteps.tsx tests/foundation/ga4-frontend.test.mjs
git commit -m "feat(ga4): connect GA4 with Google sign-in and pick a verified property"
```

---

### Task 8: Pilot part 1 — deploy OAuth, connect Expandtalk's sites, capture the service-account baseline

**Files:**
- Create: `scripts/ga4-pilot-compare.mjs`
- Test: `tests/foundation/ga4-pilot-compare.test.mjs`

The script reads the site id and session token from env/CLI at run time. Captures go to the scratchpad or `%TEMP%`,
**never into the repo**. The fixtures in the test are synthetic.

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-pilot-compare.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareCaptures } from '../../scripts/ga4-pilot-compare.mjs';

const a = { totals: { sessions: 1000, users: 800 }, rows: [{ key: '2026-11-01', sessions: 30 }, { key: '2026-11-02', sessions: 40 }] };

test('identical captures match', () => {
  assert.deepEqual(compareCaptures(a, structuredClone(a)), { ok: true, diffs: [] });
});

test('a difference above the tolerance is reported per path', () => {
  const b = structuredClone(a);
  b.totals.sessions = 1100;
  const r = compareCaptures(a, b, 0.01);
  assert.equal(r.ok, false);
  assert.deepEqual(r.diffs, [{ path: 'totals.sessions', before: 1000, after: 1100 }]);
});

test('a missing row is a difference', () => {
  const b = structuredClone(a);
  b.rows.pop();
  assert.equal(compareCaptures(a, b).ok, false);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-pilot-compare.test.mjs`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `scripts/ga4-pilot-compare.mjs`**

```js
#!/usr/bin/env node
// GA4 pilot check: capture a fixed, closed-month report through ga4-monthly-kpi before and after the switch to
// OAuth, then compare. Inputs come from env at run time; never commit a capture (it holds real numbers).
//   SUPABASE_URL=… CORTIQ_JWT=… node scripts/ga4-pilot-compare.mjs capture <site-uuid> <YYYY-MM> <out.json>
//   node scripts/ga4-pilot-compare.mjs compare <before.json> <after.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function flatten(value, path = '', out = {}) {
  if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  else out[path] = value;
  return out;
}

export function compareCaptures(before, after, tolerance = 0) {
  const a = flatten(before);
  const b = flatten(after);
  const diffs = [];
  for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[path];
    const y = b[path];
    const nx = typeof x === 'string' && x !== '' && !Number.isNaN(Number(x)) ? Number(x) : x;
    const ny = typeof y === 'string' && y !== '' && !Number.isNaN(Number(y)) ? Number(y) : y;
    if (typeof nx === 'number' && typeof ny === 'number') {
      if (Math.abs(nx - ny) > Math.abs(nx) * tolerance) diffs.push({ path, before: nx, after: ny });
    } else if (nx !== ny) diffs.push({ path, before: nx ?? null, after: ny ?? null });
  }
  return { ok: diffs.length === 0, diffs };
}

async function capture(siteId, month, out) {
  const url = process.env.SUPABASE_URL;
  const jwt = process.env.CORTIQ_JWT;
  if (!url || !jwt) throw new Error('set SUPABASE_URL and CORTIQ_JWT');
  const res = await fetch(`${url}/functions/v1/ga4-monthly-kpi`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ siteId, month }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body?.error ?? 'error'}`);
  delete body.site; // name and id are not part of the comparison
  writeFileSync(out, JSON.stringify(body, null, 2));
  console.log(`captured ${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'capture') await capture(...args);
  else if (cmd === 'compare') {
    const r = compareCaptures(JSON.parse(readFileSync(args[0], 'utf8')), JSON.parse(readFileSync(args[1], 'utf8')));
    console.log(r.ok ? 'MATCH' : JSON.stringify(r.diffs, null, 2));
    process.exit(r.ok ? 0 : 1);
  } else {
    console.error('usage: capture <site> <YYYY-MM> <out> | compare <before> <after>');
    process.exit(2);
  }
}
```

Before Step 3, open `supabase/functions/ga4-monthly-kpi/index.ts:20-40` and use the request field names it actually
reads (`siteId` plus its month/date fields) in `body`. Keep the capture to that function's real input.

- [ ] **Step 4: Run the test**

Run: `node --test tests/foundation/ga4-pilot-compare.test.mjs`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/ga4-pilot-compare.mjs tests/foundation/ga4-pilot-compare.test.mjs
git commit -m "chore(ga4): pilot capture/compare script for the OAuth switch"
```

- [ ] **Step 6: Operator — merge Tasks 1–8 and deploy OAuth (functions on the service account untouched)**

1. Merge the PR with Tasks 1–8 to `main` after review (Review Focus items 1–3, 6).
2. Push the migration:
   ```bash
   supabase db push --remote --dry-run   # expect exactly 20261226000001_ga4_oauth.sql
   supabase db push --remote --yes
   ```
3. Create the key and set the secret:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   supabase secrets set GA4_TOKEN_KEY=<that value>
   ```
   It must be a new value, never the Google Ads key.
4. In Google Cloud Console → the OAuth client CortIQ already uses (`GOOGLE_CLIENT_ID`):
   - Add the authorized redirect URI `https://cortiq.se/auth/ga4-callback`.
   - Add the scope `.../auth/analytics.readonly` to the consent screen.
   - Enable "Google Analytics Admin API" and "Google Analytics Data API" in the project.
5. Deploy the function: `supabase functions deploy ga4-oauth`.
6. `npm run build`, then FTP `dist/` (see `docs/FTP.md`). Check the live page once, then wait (Loopia polling limit).
7. Re-deploy `google-ads-oauth` (its helper now delegates to secret-box): `supabase functions deploy google-ads-oauth`.

**Verify:**
- `select tablename from pg_tables where tablename like 'ga4_%'` returns the 3 tables.
- `select has_table_privilege('authenticated','public.ga4_tokens','select')` is `false`.
- Settings → Integrations → Google Ads still shows the existing connection (an old token opens under secret-box).

- [ ] **Step 7: Operator — capture the service-account baseline, then connect Expandtalk's two sites**

1. Pick a closed month whose last day is at least 3 days ago (GA4 processing window).
2. For each of Expandtalk's two sites:
   - Copy the site UUID from the dashboard URL and the session JWT from the browser (DevTools → Application →
     `sb-…-auth-token` → `access_token`).
   - Run `SUPABASE_URL=… CORTIQ_JWT=… node scripts/ga4-pilot-compare.mjs capture <uuid> <YYYY-MM> "$TEMP/ga4-before-<n>.json"`
     (n = 1, 2; no site names in file names).
3. In Settings → Integrations → Google Analytics: Connect, sign in with the Google account that owns the property,
   then pick the same property the site uses today.

**Verify:**
- `select status, property_id is not null, verified_at is not null from ga4_connections` gives `connected, true, true`
  for both sites.
- `select site_id from sites where ga_property_id is not null except select site_id from ga4_connections where status = 'connected'`
  returns 0 rows. If any rows come back, those sites would lose GA4 in Task 9: their owners must connect first. Do not
  continue until the result is 0 or the operator has decided about each row.
- Each connected `property_id` equals that site's current `sites.ga_property_id`
  (`select count(*) from ga4_connections c join sites s on s.id = c.site_id where c.property_id <> s.ga_property_id` = 0).
- The "Test connection" button shows "GA4 responded".

---

### Task 9: Move the GA4 functions to `_shared/ga4.ts`; delete the debug functions

**Files:**
- Modify: `supabase/functions/ga4-ai-traffic/index.ts`, `ga4-import/index.ts`, `ga4-kpi-dashboard/index.ts`,
  `ga4-monthly-kpi/index.ts`, `ga4-search-terms/index.ts`, `ga4-segment-data/index.ts`, `ga4-traffic-sources/index.ts`
- Delete: `supabase/functions/ga4-kpi-dashboard-debug/`, `supabase/functions/ga4-search-terms-debug/`
- Modify: `supabase/config.toml` (remove both `-debug` blocks; `ga4-traffic-sources` and `ga4-segment-data` → `verify_jwt = true`)
- Modify: `src/components/dashboard/tabs/KPITab.tsx:110-200,477-482` (debug buttons → one "Check GA4 connection" calling `ga4OAuth('check')`)
- Modify: `src/hooks/useGASegmentAnalytics.tsx:38-42`, `src/components/dashboard/TrafficSourcesAnalysis.tsx:27,258-265,558-559` (pre-checks from `ga4_connections`)
- Modify: `tests/foundation/ga4-kpi-access.test.mjs`
- Create: `tests/foundation/ga4-no-service-account.test.mjs`

**The same change in each function:**
1. Imports: `import { requireSiteAccess } from '../_shared/site-access.ts';` and
   `import { ga4Client, ga4ErrorResponse } from '../_shared/ga4.ts';`.
2. Auth goes first, before any service-role read. Use the `requireSiteAccess(userClient, authorization, siteId)`
   block exactly as `ga4-search-terms/index.ts:30-50` has it today. `ga4-monthly-kpi`, `ga4-segment-data` and
   `ga4-traffic-sources` replace their own `getUser`/`user_id`/RLS checks with it. This lets org members read reports,
   which is the same rule the other functions already use.
3. Delete the `sites` select of `ga_property_id`/`ga_integration_enabled`, the "not configured" branch,
   `Deno.env.get('GA4_SERVICE_ACCOUNT_KEY')`, and the functions `getGoogleAccessToken`, `getGA4AccessToken`,
   `createJWT`, `signWithRSA` and `str2ab`. Keep a `sites` read only where the response includes `site_name`
   (`ga4-monthly-kpi`, `ga4-kpi-dashboard`, `ga4-ai-traffic`).
4. `const ga4 = await ga4Client(supabaseService, siteId);`. Every
   `fetch('https://analyticsdata.googleapis.com/v1beta/properties/${…}:runReport', {…body: JSON.stringify(X)})`
   becomes `await ga4.runReport(X)`. Keep the `property:` field out of `X`; `ga4Client` builds the path.
5. In the `catch`, return `ga4ErrorResponse(error, corsHeaders)` and stop echoing `error.message`/`details`.
   `ga4-traffic-sources` also stops echoing `siteId`/`userId` in its 404.

Per-function specifics:

| Function | Remove | Replace |
|---|---|---|
| `ga4-ai-traffic` | lines 41–62 (site gate + key), helpers at the end | fetch at line 177 → `ga4.runReport(body)` |
| `ga4-import` | lines 42–64 (property read), `getGA4AccessToken` (176–end of helper) | `fetchGA4Analytics({…})` takes `ga4` instead of `propertyId` and calls `ga4.runReport` at line 122; `processGA4Data` unchanged |
| `ga4-kpi-dashboard` | lines 71–101, 676–741 | `makeGA4Request(token, body, type)` → `makeGA4Request(ga4, body, type)` calling `ga4.runReport(body)`; each `get*` helper takes `ga4` in place of `(token, propertyId)` |
| `ga4-monthly-kpi` | owner check + lines 60–79, 171–223 | line 90 fetch → `ga4.runReport(reportBody)`; response `site.propertyId` → `ga4.propertyId` |
| `ga4-search-terms` | lines 57–102, 227–293 | line 152 fetch → `ga4.runReport(requestBody)` |
| `ga4-segment-data` | anon-client RLS read + lines 41–78, 296–361 | line 106 fetch → `ga4.runReport(requestBody)`; add the UUID check through `requireSiteAccess` |
| `ga4-traffic-sources` | owner check + lines 34–78, 295–360 | line 116 fetch → `ga4.runReport(requestBody)`; `propertyId` in the response (line 276) → `ga4.propertyId` |

- [ ] **Step 1: Write the failing static test** `tests/foundation/ga4-no-service-account.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../supabase/functions/', import.meta.url));
function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (p.endsWith('.ts')) yield p;
  }
}
const GA4_FUNCTIONS = ['ga4-ai-traffic', 'ga4-import', 'ga4-kpi-dashboard', 'ga4-monthly-kpi', 'ga4-search-terms',
  'ga4-segment-data', 'ga4-traffic-sources'];

test('no Edge Function uses the GA4 service account or reads sites.ga_property_id', () => {
  for (const f of files(root)) {
    const src = readFileSync(f, 'utf8');
    for (const banned of ['GA4_SERVICE_ACCOUNT_KEY', 'createJWT', 'signWithRSA', 'ga_property_id']) {
      assert.ok(!src.includes(banned), `${f} contains ${banned}`);
    }
  }
});

test('only _shared/ga4.ts calls the GA4 Data API', () => {
  for (const f of files(root)) {
    if (f.endsWith(join('_shared', 'ga4.ts'))) continue;
    assert.ok(!readFileSync(f, 'utf8').includes('analyticsdata.googleapis.com'), f);
  }
});

test('every GA4 function goes through ga4Client and requireSiteAccess', () => {
  for (const name of GA4_FUNCTIONS) {
    const src = readFileSync(join(root, name, 'index.ts'), 'utf8');
    assert.match(src, /from '\.\.\/_shared\/ga4\.ts'/, name);
    assert.match(src, /ga4Client\(/, name);
    assert.match(src, /requireSiteAccess\(/, name);
  }
});

test('the debug functions are gone', () => {
  for (const name of ['ga4-kpi-dashboard-debug', 'ga4-search-terms-debug']) {
    assert.ok(!existsSync(join(root, name)), name);
  }
});
```

- [ ] **Step 2: Update `tests/foundation/ga4-kpi-access.test.mjs`**

- Change lines 77–78 to cover all seven functions:

```js
const FUNCTIONS = ['ga4-kpi-dashboard', 'ga4-search-terms', 'ga4-ai-traffic', 'ga4-import', 'ga4-monthly-kpi',
  'ga4-segment-data', 'ga4-traffic-sources'];
```

- Change line 36 to `GA4_TOKEN_KEY: ''` in place of `GA4_SERVICE_ACCOUNT_KEY: ''`.
- In the "lets a site member through" test (lines 96–102), change the last assertion to:

```js
    assert.ok(calls.service.includes('ga4_connections'), 'authorized request reaches the GA4 connection lookup');
    assert.equal(calls.google, 0, 'mock connection is not connected, so no Google call');
```

- In the legacy `year` test (line 117), use `'ga4_connections'` in place of `'sites'`.
- The service mock returns `{ga_property_id:'123',…}` for every table. `ga4Client` reads `status` from it, finds it
  undefined and throws `ga4_not_connected`, so no Google call is made.
- Rename the config test to "config.toml requires a JWT for every GA4 function". Its loop now also covers
  traffic-sources and segment-data.

Before running, check `supabase/functions/ga4-monthly-kpi/index.ts` for its request fields. If it needs a field the
default `request()` body lacks (such as `month`), add a per-function body:
`const BODIES = { 'ga4-monthly-kpi': { siteId, month: '2026-10' } };` and use
`request(scenario.body ?? BODIES[name])`.

- [ ] **Step 3: Run both tests and confirm they fail**

Run: `node --test tests/foundation/ga4-no-service-account.test.mjs tests/foundation/ga4-kpi-access.test.mjs`
Expected: FAIL (service-account code still present; monthly-kpi/segment-data/traffic-sources do not use `requireSiteAccess`).

- [ ] **Step 4: Apply the recipe to the seven functions**

Worked example, `ga4-search-terms/index.ts`. After the existing `requireSiteAccess` block (ending ~line 50),
everything up to the GA4 call becomes:

```ts
    const supabaseService = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );
    const ga4 = await ga4Client(supabaseService, siteId);

    const requestBody = {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'searchTerm' }, { name: 'date' }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: { /* unchanged from the current file */ },
      orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
      limit: 100,
    };
    const gaData = await ga4.runReport(requestBody);
```

The `/* unchanged */` above means: copy the current file's `dimensionFilter`, dimensions and limit verbatim. Only the
`property:` key goes.

The rest of the file:
- Remove the `if (!gaResponse.ok) {…}` block (lines 163–178); `ga4.runReport` throws on errors.
- The processing of `gaData.rows` stays the same.
- The catch block becomes `return ga4ErrorResponse(error, corsHeaders);`.
- Delete everything from `// Use same auth helper` to the end of the file.

Apply the same pattern to the other six functions using the table above.

- [ ] **Step 5: Delete the debug functions and update the callers**

```bash
git rm -r supabase/functions/ga4-kpi-dashboard-debug supabase/functions/ga4-search-terms-debug
```

In `supabase/config.toml`:
- Delete the `[functions.ga4-kpi-dashboard-debug]` and `[functions.ga4-search-terms-debug]` blocks.
- Set `verify_jwt = true` under `[functions.ga4-traffic-sources]` and `[functions.ga4-segment-data]`.

In `KPITab.tsx`:
- Delete `runDebugTest` and `runKPIDebug` (lines ~110–200) and their two buttons (lines ~477–482).
- Add:

```tsx
  const checkGa4 = async () => {
    if (!selectedSite?.id) return;
    setCheckingGA(true);
    try {
      const r = await ga4OAuth<{ status: string; property_name: string | null; metadata_ok: boolean }>('check', { site_id: selectedSite.id });
      toast({
        title: r.metadata_ok ? 'GA4 responded' : 'GA4 not reachable',
        description: r.metadata_ok ? `Property: ${r.property_name ?? 'unknown'}` : GA4_ERROR_TEXT[r.status === 'needs_reconnect' ? 'ga4_needs_reconnect' : 'ga4_not_connected'],
        variant: r.metadata_ok ? 'default' : 'destructive',
      });
    } catch (e) {
      toast({ title: 'GA4 check failed', description: GA4_ERROR_TEXT[(e as Error).message] ?? 'Try again later', variant: 'destructive' });
    } finally {
      setCheckingGA(false);
    }
  };
```

  plus one button `<Button onClick={checkGa4} variant="ghost" size="sm" className="justify-start" disabled={checkingGA}>Check GA4 connection</Button>`.

In `useGASegmentAnalytics.tsx` (lines 38–42):
- Replace the `sites` select with `ga4_connections` `status`, and gate on `status === 'connected'`.
- Map the function's 409 error codes through `GA4_ERROR_TEXT`.

In `TrafficSourcesAnalysis.tsx`:
- Read `useGa4Connection(selectedSite?.id)`.
- `hasGAIntegration = connection?.status === 'connected'`.
- The "Open in GA4" link uses `connection.property_id`.
- Drop `ga_property_id` from the local type (line 27) and the `sites` select (line 258).

`ga4_connections` is owner-readable only, so an org member sees "not connected" in these pre-checks even when reports
work. That is acceptable for the pilot (Expandtalk's sites have one owner). It is listed as a follow-up in the
self-review.

- [ ] **Step 6: Run the tests**

Run: `node --test tests/foundation/ga4-no-service-account.test.mjs tests/foundation/ga4-kpi-access.test.mjs tests/foundation/ga4-client.test.mjs && npm run -s test:foundation`
Expected: PASS for all. `ga-property-guard.test.mjs` still passes (the column and guard still exist).

- [ ] **Step 7: Build and commit**

```bash
npm run build
git add -A supabase/functions/ga4-* supabase/config.toml src/components/dashboard/tabs/KPITab.tsx \
  src/hooks/useGASegmentAnalytics.tsx src/components/dashboard/TrafficSourcesAnalysis.tsx \
  tests/foundation/ga4-kpi-access.test.mjs tests/foundation/ga4-no-service-account.test.mjs
git commit -m "feat(ga4): all GA4 functions on the OAuth client; service account and debug functions removed"
```

- [ ] **Step 8: Operator — deploy the switch and compare**

Only when Task 8 Step 7's checks passed:
1. Merge after review (Review Focus item 4).
2. Deploy the seven functions:
   ```bash
   supabase functions deploy ga4-ai-traffic ga4-import ga4-kpi-dashboard ga4-monthly-kpi ga4-search-terms ga4-segment-data ga4-traffic-sources
   ```
3. `npm run build` and FTP `dist/` (the KPITab without debug buttons must be live before step 4).
4. Delete the two debug functions:
   ```bash
   supabase functions delete ga4-kpi-dashboard-debug
   supabase functions delete ga4-search-terms-debug
   ```
5. For each of the two sites, capture the same month as in Task 8 into `"$TEMP/ga4-after-<n>.json"`, then run
   `node scripts/ga4-pilot-compare.mjs compare "$TEMP/ga4-before-<n>.json" "$TEMP/ga4-after-<n>.json"`.

**Verify:**
- Both comparisons print `MATCH`. If one doesn't:
  - Check that the property ids are the same (Task 8 Step 7).
  - Check that the month is closed.
  - Do not start the 7-day clock until both match.
- The KPI tab, Traffic sources, segment analytics and AI-traffic views load for both sites.
- `supabase functions list` shows no `-debug` GA4 function.
- **Day 0 of the 7-day pilot** = the date both comparisons matched. Record it in the PR description.

---

### Task 10: MCP tool `cortiq_ga4_report` (needs Plan 1 merged)

The spec calls this tool `ga4_report`. Plan 1's naming rule (catalog test and the `mcp_tool_calls.tool` CHECK) requires
`^cortiq_[a-z0-9_]+$`, so it is `cortiq_ga4_report`.

**Files:**
- Modify: `supabase/functions/_shared/mcp/types.ts` (`ToolServices.ga4`, `ToolErrorCode`/`ErrorCode` GA4 codes,
  `PropSchema` array type)
- Modify: `supabase/functions/_shared/mcp/input.ts` (`checkProp` handles `array`)
- Modify: `supabase/functions/_shared/mcp/audit.ts` (`AuditOutcome` GA4 codes), `privacy.ts` (`ERRORS` entries)
- Create: `supabase/functions/_shared/mcp/services.ts` (`buildServices`, `ga4Service`)
- Modify: `supabase/functions/_shared/mcp/catalog.ts` (one entry), `supabase/functions/mcp-server/index.ts` (pass
  `services: buildServices(client)` to `callTool`)
- Create: `supabase/functions/_shared/mcp/tools/ga4.ts`; modify `tools/common.ts` (GA4 input check)
- Create: `supabase/migrations/20261226000002_mcp_ga4_outcomes.sql`
- Modify: the API-key permission picker Plan 1 added to `ApiKeyManager` (enable `ga4:read` for sites with a
  connected GA4; admin-only until the Task 12 gate)
- Modify: `tests/foundation/mcp-tool-isolation.test.mjs`, `tests/mcp-e2e/tools.test.mjs` (tool count 22 → 23)
- Create: `tests/foundation/mcp-ga4-report.test.mjs`

**Interfaces:**
- Consumes (Plan 1): `ToolContext` (`ctx.siteId`, `ctx.now`, `ctx.services`), `ToolHandler`, `ToolError` from
  `../errors.ts`, `CATALOG`/`ToolMeta`, `callTool(deps, …)` with `deps.services`.
- Consumes (this plan): `ga4Client(svc, siteId)`, `Ga4Client`, `Ga4Metadata`, `Ga4Error` from `_shared/ga4.ts` (Task 4).
- Produces:
```ts
// types.ts
import type { Ga4Client } from '../ga4.ts';
export interface ToolServices { ga4?: () => Promise<Ga4Client> }   // bound to the authorized site by the pipeline
export type ToolErrorCode = 'invalid_input' | 'ga4_not_configured' | 'ga4_not_connected' | 'ga4_needs_reconnect'
  | 'ga4_api_error';
// PropSchema gains: type 'array', items?: PropSchema, minItems?: number, maxItems?: number

// services.ts
export function ga4Service(client: DbClient, siteId: string, make?: typeof ga4Client): () => Promise<Ga4Client>;
export const buildServices: (client: DbClient) => (siteId: string) => ToolServices;

// tools/common.ts (tools/*.ts files export only cortiq_* handlers, Plan 1 Task 9)
export const GA4_REPORT_LIMITS = { maxDays: 400, maxRows: 1000, maxDimensions: 9, maxMetrics: 10 } as const;
export function validateGa4ReportInput(input: Record<string, unknown>, metadata: { dimensions: string[]; metrics: string[] },
  today: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: string };
// tools/ga4.ts
export const cortiq_ga4_report: ToolHandler;
```

The handler never sees a database client or a token: the pipeline hands it `ctx.services.ga4`, which `buildServices`
binds to the authorized site. `ga4Service` turns every `Ga4Error` into a `ToolError` with the same code and a fixed
message, so the handler needs no GA4 import beyond types.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mcp-ga4-report.test.mjs`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cortiq_ga4_report } from '../../supabase/functions/_shared/mcp/tools/ga4.ts';
import { validateGa4ReportInput } from '../../supabase/functions/_shared/mcp/tools/common.ts';
import { ga4Service } from '../../supabase/functions/_shared/mcp/services.ts';
import { ToolError } from '../../supabase/functions/_shared/mcp/errors.ts';
import { Ga4Error } from '../../supabase/functions/_shared/ga4.ts';
import { CATALOG } from '../../supabase/functions/_shared/mcp/catalog.ts';
import { validateInput } from '../../supabase/functions/_shared/mcp/input.ts';
import { listTools } from '../../supabase/functions/_shared/mcp/registry.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const meta = { dimensions: ['date', 'country', 'sessionSource', 'customUser:member_id', 'customEvent:plan'], metrics: ['sessions', 'activeUsers'] };
const today = '2026-12-20';
const good = { start_date: '2026-11-01', end_date: '2026-11-30', dimensions: ['date'], metrics: ['sessions'] };
const entry = CATALOG.find((m) => m.name === 'cortiq_ga4_report');

test('catalog entry', () => {
  assert.ok(entry);
  assert.equal(entry.permission, 'ga4:read');
  assert.deepEqual(entry.dataClasses, ['aggregate']);
  assert.deepEqual(entry.tables, []);
  assert.equal(entry.status, 'beta');
  assert.equal(entry.costUnits, 5);
  assert.equal(entry.inputSchema.additionalProperties, false);
  assert.ok(!('property_id' in entry.inputSchema.properties), 'property comes from the connection, never input');
});

test('the pipeline validator checks arrays: type, item type, length', () => {
  assert.equal(validateInput(entry.inputSchema, good).ok, true);
  for (const bad of [
    { ...good, metrics: 'sessions' },
    { ...good, metrics: [1] },
    { ...good, metrics: [] },
    { ...good, dimensions: Array(10).fill('date') },
    { ...good, metrics: ['x'.repeat(101)] },
  ]) assert.equal(validateInput(entry.inputSchema, bad).ok, false, JSON.stringify(bad).slice(0, 60));
});

test('valid input builds a runReport body with a row limit', () => {
  const r = validateGa4ReportInput({ ...good, limit: 50 }, meta, today);
  assert.equal(r.ok, true);
  assert.deepEqual(r.body.dateRanges, [{ startDate: '2026-11-01', endDate: '2026-11-30' }]);
  assert.deepEqual(r.body.dimensions, [{ name: 'date' }]);
  assert.equal(r.body.limit, 50);
  assert.equal(validateGa4ReportInput(good, meta, today).body.limit, 1000);
});

test('rejects unknown and custom user-scoped names, bad ranges', () => {
  const bad = [
    [{ ...good, dimensions: ['pagePathPlusQueryString'] }, 'unknown_dimension'],
    [{ ...good, dimensions: ['customUser:member_id'] }, 'dimension_not_allowed'],
    [{ ...good, metrics: ['revenuePerUser2'] }, 'unknown_metric'],
    [{ ...good, start_date: '2025-01-01', end_date: '2026-11-30' }, 'range_too_long'],
    [{ ...good, start_date: '2026-12-01', end_date: '2026-11-01' }, 'bad_date_range'],
    [{ ...good, end_date: '2026-12-25' }, 'bad_date_range'],
  ];
  for (const [input, error] of bad) assert.deepEqual(validateGa4ReportInput(input, meta, today), { ok: false, error }, error);
});

const ctxWith = (ga4) => ({ siteId: SITE, now: new Date(`${today}T12:00:00Z`), services: { ga4 }, annotate() {},
  principal: Object.freeze({ keyId: 'k', permissions: new Set(['ga4:read']) }), db: {} });

test('handler uses only the service bound by the pipeline', async () => {
  const seen = [];
  const fake = { propertyId: '123456789', getMetadata: async () => meta, runReport: async (b) => { seen.push(b); return { rows: [], rowCount: 0 }; } };
  const out = await cortiq_ga4_report(ctxWith(async () => fake), good);
  assert.equal(seen.length, 1);
  assert.deepEqual(out, { rows: [], row_count: 0 });
});

test('bad names become ToolError invalid_input with a fixed message', async () => {
  const fake = { getMetadata: async () => meta, runReport: async () => assert.fail('must not run') };
  await assert.rejects(cortiq_ga4_report(ctxWith(async () => fake), { ...good, dimensions: ['customUser:member_id'] }),
    (e) => e instanceof ToolError && e.code === 'invalid_input' && !e.message.includes('member_id'));
});

test('no ga4 service → ga4_not_connected', async () => {
  await assert.rejects(cortiq_ga4_report(ctxWith(undefined), good), (e) => e instanceof ToolError && e.code === 'ga4_not_connected');
});

test('ga4Service binds the site and maps Ga4Error to ToolError with the same code', async () => {
  const sites = [];
  const ok = ga4Service({}, SITE, async (_c, siteId) => { sites.push(siteId); return {
    propertyId: '1', getMetadata: async () => meta,
    runReport: async () => { throw new Ga4Error('ga4_needs_reconnect'); }, runRealtimeReport: async () => ({}) }; });
  const c = await ok();
  assert.deepEqual(sites, [SITE]);
  await assert.rejects(c.runReport({}), (e) => e instanceof ToolError && e.code === 'ga4_needs_reconnect');
  const none = ga4Service({}, SITE, async () => { throw new Ga4Error('ga4_not_connected'); });
  await assert.rejects(none(), (e) => e instanceof ToolError && e.code === 'ga4_not_connected');
  const other = ga4Service({}, SITE, async () => { throw new Error('boom'); });
  await assert.rejects(other(), (e) => !(e instanceof ToolError), 'unknown errors stay generic (tool_failed)');
});

test('hidden without ga4:read, listed with it', () => {
  const p = (perms) => ({ keyId: 'k', primarySiteId: SITE, siteIds: [SITE], permissions: new Set(perms), rateLimit: 100, expiresAt: null });
  assert.ok(!listTools(p(['analytics:read'])).some((m) => m.name === 'cortiq_ga4_report'));
  assert.ok(listTools(p(['analytics:read', 'ga4:read'])).some((m) => m.name === 'cortiq_ga4_report'));
});

test('migration allows the GA4 outcomes', () => {
  const sql = readFileSync('supabase/migrations/20261226000002_mcp_ga4_outcomes.sql', 'utf8');
  for (const c of ['ga4_not_configured', 'ga4_not_connected', 'ga4_needs_reconnect', 'ga4_api_error']) assert.ok(sql.includes(`'${c}'`), c);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/mcp-ga4-report.test.mjs`
Expected: FAIL (module `tools/ga4.ts` missing).

- [ ] **Step 3: Extend Plan 1's types and validator**

In `types.ts`: add the `Ga4Client` type import, replace `export interface ToolServices {}` (and its lint comment) with
`export interface ToolServices { ga4?: () => Promise<Ga4Client> }`, set `ToolErrorCode` as in Interfaces, and add the
four GA4 codes to `ErrorCode`. Extend `PropSchema`:
```ts
export interface PropSchema {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description?: string;
  enum?: readonly string[];
  format?: 'date' | 'uuid';
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: PropSchema;     // array only; scalar item types only
  minItems?: number;
  maxItems?: number;
}
```
In `input.ts` `checkProp`, add before the closing brace of the `switch`:
```ts
    case 'array': {
      if (!Array.isArray(v)) return `${name} must be an array`;
      if (p.minItems !== undefined && v.length < p.minItems) return `${name} has too few items`;
      if (p.maxItems !== undefined && v.length > p.maxItems) return `${name} has too many items`;
      if (!p.items || p.items.type === 'array') return `${name} has an unsupported type`;
      for (const item of v) { if (checkProp(name, p.items, item)) return `${name} has an invalid item`; }
      return null;
    }
```
In `audit.ts` add the four codes to `AuditOutcome`. In `privacy.ts` add `ERRORS` entries (fixed text):
`ga4_not_configured` "GA4 is not available on this server.", `ga4_not_connected` "No GA4 property is connected to this
site. Connect one in Settings → Integrations.", `ga4_needs_reconnect` "The GA4 connection must be renewed in Settings →
Integrations.", `ga4_api_error` "Google Analytics did not answer. Try again later."

- [ ] **Step 4: Migration**

`supabase/migrations/20261226000002_mcp_ga4_outcomes.sql`:
```sql
-- GA4 tool outcomes for the MCP audit (Plan 2 Task 10). Same values as ToolErrorCode in _shared/mcp/types.ts.
ALTER TABLE public.mcp_tool_calls DROP CONSTRAINT IF EXISTS mcp_tool_calls_outcome_check;
ALTER TABLE public.mcp_tool_calls ADD CONSTRAINT mcp_tool_calls_outcome_check CHECK (outcome IN (
  'ok', 'denied_permission', 'denied_site', 'rate_limited', 'rate_limit_unavailable', 'invalid_input', 'error',
  'ga4_not_configured', 'ga4_not_connected', 'ga4_needs_reconnect', 'ga4_api_error'));
```
Before writing it, run `grep -n "outcome" supabase/migrations/*_mcp_tool_calls*.sql` and use the constraint name Plan 1
actually created (Postgres names an inline column CHECK `mcp_tool_calls_outcome_check`). Task 11's migration is
`20261226000003`.

- [ ] **Step 5: `services.ts`**

```ts
// Services the pipeline hands to tool handlers, bound to the authorized site. Handlers never get a client or a token.
import { ga4Client, Ga4Error, type Ga4Client } from '../ga4.ts';
import { ToolError } from './errors.ts';
import { ERRORS } from './privacy.ts';
import type { DbClient, ToolServices } from './types.ts';

function asToolError(e: unknown): never {
  if (e instanceof Ga4Error) throw new ToolError(e.code, ERRORS[e.code].message);
  throw e;
}

export function ga4Service(client: DbClient, siteId: string, make: typeof ga4Client = ga4Client): () => Promise<Ga4Client> {
  return async () => {
    // deno-lint-ignore no-explicit-any
    const c = await make(client as any, siteId).catch(asToolError);
    return {
      propertyId: c.propertyId,
      getMetadata: () => c.getMetadata().catch(asToolError),
      runReport: (b) => c.runReport(b).catch(asToolError),
      runRealtimeReport: (b) => c.runRealtimeReport(b).catch(asToolError),
    };
  };
}

export const buildServices = (client: DbClient) => (siteId: string): ToolServices => ({ ga4: ga4Service(client, siteId) });
```
In `mcp-server/index.ts`, where the transport calls `callTool({ client, principal, … }, name, args)`, add
`services: buildServices(client)`.

- [ ] **Step 6: Catalog entry and handler**

Append to `CATALOG` in `catalog.ts` (group `Sites & Schema` is wrong for it; add `'Google Analytics'` to the `group`
union in `types.ts` and to the doc generator's group order):
```ts
{
  name: 'cortiq_ga4_report',
  title: 'GA4 report',
  group: 'Google Analytics',
  description: 'Beta. Aggregate report from the Google Analytics 4 property connected to this site. Dimensions and ' +
    'metrics must be GA4 API names available on the property; user-scoped custom dimensions are refused. ' +
    'At most 400 days and 1000 rows.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['start_date', 'end_date', 'metrics'],
    properties: {
      start_date: { type: 'string', format: 'date' },
      end_date: { type: 'string', format: 'date' },
      dimensions: { type: 'array', items: { type: 'string', maxLength: 100 }, maxItems: 9 },
      metrics: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 10 },
      limit: { type: 'integer', minimum: 1, maximum: 1000 },
    },
  },
  permission: 'ga4:read',
  dataClasses: ['aggregate'],
  costUnits: 5,
  status: 'beta',
  tables: [],
},
```

Append to `supabase/functions/_shared/mcp/tools/common.ts`:
```ts
// GA4 report input: names must exist in the property's metadata; customUser:* dimensions are refused (they can carry
// user ids). Types, lengths and date format were already checked by the pipeline against the catalog schema.
export const GA4_REPORT_LIMITS = { maxDays: 400, maxRows: 1000, maxDimensions: 9, maxMetrics: 10 } as const;
const DAY_MS = 86_400_000;
const day = (s: unknown) => (typeof s === 'string' ? Date.parse(`${s}T00:00:00Z`) : NaN);

export function validateGa4ReportInput(input: Record<string, unknown>, metadata: { dimensions: string[]; metrics: string[] },
  today: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const start = day(input.start_date);
  const end = day(input.end_date);
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || end > day(today)) return { ok: false, error: 'bad_date_range' };
  if ((end - start) / DAY_MS + 1 > GA4_REPORT_LIMITS.maxDays) return { ok: false, error: 'range_too_long' };
  const dims = (input.dimensions as string[] | undefined) ?? [];
  const mets = input.metrics as string[];
  for (const d of dims) {
    if (!metadata.dimensions.includes(d)) return { ok: false, error: 'unknown_dimension' };
    if (d.startsWith('customUser:')) return { ok: false, error: 'dimension_not_allowed' };
  }
  for (const m of mets) if (!metadata.metrics.includes(m)) return { ok: false, error: 'unknown_metric' };
  return {
    ok: true,
    body: {
      dateRanges: [{ startDate: input.start_date, endDate: input.end_date }],
      dimensions: dims.map((name) => ({ name })),
      metrics: mets.map((name) => ({ name })),
      limit: (input.limit as number | undefined) ?? GA4_REPORT_LIMITS.maxRows,
    },
  };
}
```

`supabase/functions/_shared/mcp/tools/ga4.ts`:
```ts
// cortiq_ga4_report: an aggregate GA4 report for the key's site, on the property bound in ga4_connections.
import type { ToolHandler } from '../types.ts';
import { ToolError } from '../errors.ts';
import { validateGa4ReportInput } from './common.ts';

export const cortiq_ga4_report: ToolHandler = async (ctx, input) => {
  if (!ctx.services.ga4) throw new ToolError('ga4_not_connected', 'No GA4 property is connected to this site.');
  const client = await ctx.services.ga4();
  const checked = validateGa4ReportInput(input, await client.getMetadata(), ctx.now.toISOString().slice(0, 10));
  if (!checked.ok) throw new ToolError('invalid_input', `Invalid GA4 request: ${checked.error}.`);
  const report = await client.runReport(checked.body);
  return { rows: report?.rows ?? [], row_count: Number(report?.rowCount ?? 0) };
};
```
`checked.error` is one of our own fixed codes, never caller text, so the message cannot echo input.

In `registry.ts` add `import * as ga4 from './tools/ga4.ts';` and spread `...ga4` into `HANDLERS`. In
`mcp-tool-isolation.test.mjs` (both `22`s) and the E2E `tools/list` count, change 22 → 23.

- [ ] **Step 7: Run the tests**

Run: `node --test tests/foundation/mcp-ga4-report.test.mjs && npm run test:foundation`
Expected: PASS, including Plan 1's static isolation test (the handler names no table and imports only `../types.ts`
, `../errors.ts` and `./common.ts`) and its pipeline tests. Then regenerate the docs: `node scripts/gen-mcp-docs.mjs` (the drift
test requires the new entry in `SKILL.md` and the `MCPServerConfig` list).

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/_shared/mcp supabase/functions/mcp-server/index.ts supabase/migrations/20261226000002_mcp_ga4_outcomes.sql tests/foundation/mcp-ga4-report.test.mjs tests/foundation/mcp-tool-isolation.test.mjs tests/mcp-e2e src/components/dashboard/ApiKeyManager.tsx
git add -u
git commit -m "feat(mcp): cortiq_ga4_report behind ga4:read"
```

- [ ] **Step 9: Operator — deploy**

`supabase db push --remote --dry-run` (only `20261226000002` pending), then `--yes`; `supabase functions deploy mcp-server`.

**Verify:** with an admin-created test key on one Expandtalk site, holding `analytics:read` + `ga4:read`:
- `tools/list` contains `cortiq_ga4_report`.
- `tools/call cortiq_ga4_report {start_date, end_date, metrics:['sessions']}` returns rows.
- The same call with a key without `ga4:read` is refused (`denied_permission`).
- A key for a site without a GA4 connection gets `ga4_not_connected`, and `mcp_tool_calls` has a row with that outcome.

---

### Task 11: Retire the service account (after 7 days on OAuth)

**Files:**
- Create: `supabase/migrations/20261226000003_drop_ga_property_id.sql`
- Modify: `src/integrations/supabase/types.ts` (regenerated), `src/hooks/useIntegrations.tsx:20`
- Delete: `tests/foundation/ga-property-guard.test.mjs`
- Create: `tests/foundation/ga-property-drop.test.mjs`

**Gate:**
- Day 0 (Task 9 Step 8) + 7 days have passed.
- Both Expandtalk sites still show `status = 'connected'`.
- No `needs_reconnect` was seen in that period (`select status, last_error, updated_at from ga4_connections`).

- [ ] **Step 1: Write the failing test** `tests/foundation/ga-property-drop.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the drop migration removes the guard and the column but keeps the change log', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TYPE public.app_role AS ENUM ('admin');
    CREATE FUNCTION public.has_role(_u uuid, _r public.app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, ga_property_id text);
  `);
  await db.exec(read('../../supabase/migrations/20261221000001_ga_property_guard.sql'));
  await db.exec(read('../../supabase/migrations/20261226000003_drop_ga_property_id.sql'));
  const col = await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'sites' AND column_name = 'ga_property_id'`);
  assert.equal(col.rows.length, 0);
  const trg = await db.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.sites'::regclass AND NOT tgisinternal`);
  assert.equal(trg.rows.length, 0);
  const fns = await db.query(`SELECT proname FROM pg_proc WHERE proname IN ('guard_ga_property_id', 'log_ga_property_change')`);
  assert.equal(fns.rows.length, 0);
  const log = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'ga_property_changes'`);
  assert.equal(log.rows.length, 1, 'audit history kept');
});

test('no frontend code reads ga_property_id any more (generated types excepted until regenerated)', () => {
  for (const f of ['src/hooks/useIntegrations.tsx', 'src/hooks/useAcquisitionReadiness.ts', 'src/hooks/useGASegmentAnalytics.tsx',
    'src/components/dashboard/TrafficSourcesAnalysis.tsx', 'src/components/dashboard/GoogleAnalyticsIntegration.tsx',
    'src/components/dashboard/setup/acquisitionSteps.tsx']) {
    assert.ok(!read(`../../${f}`).includes('ga_property_id'), f);
  }
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga-property-drop.test.mjs`
Expected: FAIL (migration missing; `useIntegrations.tsx` still has the field).

- [ ] **Step 3: Write `supabase/migrations/20261226000003_drop_ga_property_id.sql`**

```sql
-- Retire the GA4 service account (MCP architecture spec §6.5). Every GA4 Edge Function reads the property from
-- ga4_connections (per-site Google sign-in), so sites.ga_property_id and its admin-only guard (20261221000001) have
-- no reader left. ga_property_changes is kept as audit history (service role only).
DROP TRIGGER IF EXISTS sites_guard_ga_property_id ON public.sites;
DROP TRIGGER IF EXISTS sites_log_ga_property_change ON public.sites;
DROP FUNCTION IF EXISTS public.guard_ga_property_id();
DROP FUNCTION IF EXISTS public.log_ga_property_change();
ALTER TABLE public.sites DROP COLUMN IF EXISTS ga_property_id;
COMMENT ON TABLE public.ga_property_changes IS
  'History of sites.ga_property_id changes until the column was dropped (20261226000003). Service role only.';
```

- [ ] **Step 4: Remove the last frontend references and the old guard test**

```bash
git rm tests/foundation/ga-property-guard.test.mjs
```

- Delete `ga_property_id?: string;` at `src/hooks/useIntegrations.tsx:20`.
- Check that nothing else is left: `git grep -n ga_property_id -- src supabase/functions scripts public`. Expect only
  `src/integrations/supabase/types.ts` and old migrations.

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/ga-property-drop.test.mjs && npm run -s test:foundation`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261226000003_drop_ga_property_id.sql tests/foundation/ga-property-drop.test.mjs src/hooks/useIntegrations.tsx
git commit -m "chore(ga4): drop sites.ga_property_id and its guard after the OAuth pilot"
```

- [ ] **Step 7: Operator — retire in this order**

1. **Remove the secret:** `supabase secrets unset GA4_SERVICE_ACCOUNT_KEY`.
   *Verify:* `supabase secrets list` no longer lists it, and the GA4 views still load for both sites.
2. **Remove the account in GA4:** in both GA4 properties, Admin → Property access management → remove the
   service-account user (the `…iam.gserviceaccount.com` address).
   *Verify:* the user is gone from the access list in both properties.
3. **Remove the Cloud key:** in Google Cloud → IAM → Service accounts → that account → Keys, delete the key, or
   disable the account if nothing else uses it.
   *Verify:* the key list is empty or the account is disabled.
4. **Push the migration after merge:**
   ```bash
   supabase db push --remote --dry-run   # expect exactly 20261226000003_drop_ga_property_id.sql
   supabase db push --remote --yes
   ```
   *Verify:* `select column_name from information_schema.columns where table_name='sites' and column_name='ga_property_id'`
   returns 0 rows, and `select count(*) from ga_property_changes` is unchanged from before the push.
5. **Regenerate types:** `supabase gen types typescript --project-id <id> > src/integrations/supabase/types.ts`.
   Run `npx tsc --noEmit -p tsconfig.app.json`, commit the types as
   `chore(types): regenerate after ga_property_id drop`, then build and FTP `dist/`.
6. **Final check:** for both sites, the KPI tab, Traffic sources and the MCP `cortiq_ga4_report` call still work, and
   `node --test tests/foundation/ga4-no-service-account.test.mjs` passes on `main`.

---

### Task 12: Disclosure and the external-customer gate

**Files:**
- Modify: `GDPR.md` (sub-processor table line ~94 and a new "GA4 read access" section)
- Modify: `src/content/privacy.ts`, `src/content/privacy-sv.ts` (new paragraph in the integrations/sub-processor part)
- Create: `docs/legal/drafts/dpa-1.9-ga4-read-access.md`
- Modify: `GoogleAnalyticsIntegration.tsx` (connect button admin-only until the gate is lifted)
- Test: `tests/foundation/ga4-disclosure.test.mjs`

- [ ] **Step 1: Write the failing test** `tests/foundation/ga4-disclosure.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('GA4 read access is disclosed in GDPR.md, both privacy policies and a DPA draft', () => {
  assert.match(read('GDPR.md'), /GA4 read access/);
  assert.match(read('src/content/privacy.ts'), /analytics\.readonly|read-only access to Google Analytics/i);
  assert.match(read('src/content/privacy-sv.ts'), /läsbehörighet|endast läsåtkomst/i);
  assert.match(read('docs/legal/drafts/dpa-1.9-ga4-read-access.md'), /Status: draft/);
});

test('connecting GA4 stays admin-only until the gate is lifted', () => {
  assert.match(read('src/components/dashboard/GoogleAnalyticsIntegration.tsx'), /GA4_OAUTH_PUBLIC\s*=\s*false/);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --test tests/foundation/ga4-disclosure.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Write the texts**

`GDPR.md`:
- Change the Google row in the sub-processor table to:
  `| Google (optional) | GA4 if configured; read-only GA4 reporting access when the customer connects GA4 | EU/US | [DPA](https://business.safety.google/adsprocessorterms/) |`.
- Add a `### GA4 read access` section:
  - The customer's owner signs in with Google and grants the `analytics.readonly` scope.
  - CortIQ stores a sealed refresh token and the chosen property id only.
  - Reports are fetched on request (dashboard or MCP `cortiq_ga4_report`), shown in aggregate and not stored except where an
    existing feature already stores them (`ga4-import`).
  - Disconnect revokes the token at Google and deletes it. Deleting the site deletes everything.
  - No Google account email is stored.

`src/content/privacy.ts`: in the integrations part, add one paragraph with the same facts in plain English (owner
grants read-only access, sealed token, property id, disconnect revokes and deletes, no email stored).
`src/content/privacy-sv.ts`: the same in Swedish ("endast läsåtkomst", "förseglad token", "koppla från återkallar och raderar").

`docs/legal/drafts/dpa-1.9-ga4-read-access.md`:
- Header lines `Status: draft — jurist review required before any external customer connects GA4`, and
  `Builds on: DPA 1.8 draft`.
- Sections:
  - Processing: GA4 reporting data read on the customer's instruction.
  - Categories: aggregate reporting data; no user-level export.
  - Storage: sealed refresh token, property id, property name.
  - Sub-processor: Google as the customer's own controller-side service; CortIQ only calls its API.
  - Deletion: on disconnect and site delete.
  - Open questions for the jurist:
    - Is Google here a sub-processor of CortIQ or the customer's own processor?
    - Must the MCP tool output be listed separately?

Use no customer names and no product claims beyond these facts. Follow the copy rule "CortIQ's technical defaults,
not legal advice" where the privacy texts already use it.

`GoogleAnalyticsIntegration.tsx`:
- Add `const GA4_OAUTH_PUBLIC = false; // lift only after spec §9 isolation suite + DPA 1.9 jurist review`.
- Render the connect button only when `GA4_OAUTH_PUBLIC || isAdmin`, where `isAdmin` comes from the existing
  admin-role hook the dashboard uses.
- Everyone else sees: "Google Analytics connection is in private beta."

- [ ] **Step 4: Run tests and build**

Run: `node --test tests/foundation/ga4-disclosure.test.mjs && npm run -s test:foundation && npm run build`
Expected: PASS; build succeeds (the prerendered privacy pages contain the new paragraph).

- [ ] **Step 5: Commit**

```bash
git add GDPR.md src/content/privacy.ts src/content/privacy-sv.ts docs/legal/drafts/dpa-1.9-ga4-read-access.md \
  src/components/dashboard/GoogleAnalyticsIntegration.tsx tests/foundation/ga4-disclosure.test.mjs
git commit -m "docs(ga4): disclose GA4 read access; connect stays admin-only until the gate"
```

- [ ] **Step 6: Operator — gate (not done in this plan)**

Lifting `GA4_OAUTH_PUBLIC` and the admin-only `ga4:read` key option is a separate, reviewed commit. Do it only when:
- Spec §9's isolation suite passes.
- The jurist agent has reviewed the privacy texts and DPA 1.9.
- The Google OAuth consent screen is verified for the `analytics.readonly` scope (Google's app verification, needed
  for external users).

---

## Self-review

**Spec coverage (§6, §8, §10 Plan 2, §12 Q4):**

| Spec item | Task |
|---|---|
| §6.1 `ga4Client` with `runReport`/`runRealtimeReport`/`getMetadata`, per-isolate cache, no service-account branch, `ga4_not_connected` | 4 |
| §6.1 all functions moved; debug functions deleted (a current use was found in KPITab; replaced by `check`) | 9 |
| §6.2 `start`/`callback`/`disconnect`, signed state with nonce, 10 min, exact scope, sealed token | 6 |
| §6.2 `secret-box.ts` with purpose, `GA4_TOKEN_KEY`, AAD `cortiq-ga4-refresh-token-v1`, Ads unchanged | 1 |
| §6.2 review items: nonce single-use, fixed redirect URI, PKCE, FK cascade, `v2:` rotation | 2, 3, 6, 1 |
| §6.3 `accountSummaries.list` with the customer's token, server re-check | 6 |
| §6.3 `ga4_connections` owner SELECT, `ga4_tokens` service only | 2 |
| §6.3 `invalid_grant`/403 → `needs_reconnect`, no fallback | 4, 6 |
| §6.3 `ga_property_id` + guard kept until retirement, then dropped | 9 (kept), 11 (dropped) |
| §6.4 `cortiq_ga4_report` whitelist from metadata, ≤ 400 days, row limit, `ga4:read`, verified connection | 10 |
| §6.4 `ga4_realtime` (optional) | not built; `runRealtimeReport` is ready in Task 4 |
| §6.5 pilot on both Expandtalk sites, comparison, switch, 7 days, secret removed, GA4 access removed, column dropped | 8, 9, 11 |
| §8 only an email hash; DPA/privacy before external customers | 12 (no email stored at all, see gaps) |
| §10 acceptance (each line) | 6+8 deploy; 1 key/AAD; 6 property; 9 + static test; 9+11 pilot/retirement; 10 |
| External-customer gate | Global Constraints, 12 |

**Placeholder scan:**
- No TBDs.
- Two steps tell the implementer to read a field name from a named file before writing code, because the spec does
  not fix it and the plan must not guess: `ga4-monthly-kpi` request fields (Tasks 8/9) and the `Deno.serve`/`serve`
  form (Task 6).
- Task 10 Step 5's test body depends on Plan 1 helper names. It is marked as a dependency, not left open.

**Type consistency:**
- `Ga4Connection.status` values match the SQL CHECK.
- `last_error` values match the SQL CHECK and `markNeedsReconnect`.
- `Ga4Error` codes match `GA4_ERROR_TEXT` keys and the edge function error codes.
- `SealPurpose` is used the same way in Tasks 1, 4 and 6.

**Follow-ups outside this plan:**
- Org members cannot read `ga4_connections` (owner RLS), so frontend pre-checks show them "not connected" even
  though reports work. Fix later with a member-readable view or the `check` action.
- `ga4_realtime` tool.
