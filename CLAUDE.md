# CLAUDE.md — CortIQ

CortIQ is an open-source web analytics platform focused on AI bot intelligence and cookie-free tracking, built by Expandtalk Corporation AB.

---

## Stack

- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, TanStack Query
- **Backend**: Supabase (PostgreSQL + Deno Edge Functions + RLS)
- **Charts**: Recharts, Leaflet.js
- **Session replay**: rrweb 2.0
- **Tracking script**: Vanilla JS, embeddable on any site

Key numbers: 66 DB tables · 76 Edge Functions · 144 migrations · 135 dashboard components (28 tabs)

---

## Local development

```bash
npm install
cp .env.example .env   # fill in VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_SUPABASE_PROJECT_ID
npm run dev            # → http://localhost:8080
```

The dev server connects to the Supabase cloud project. There is no local Supabase emulator setup.

---

## Project structure

```
src/
  components/dashboard/   # All dashboard UI — tabs, widgets, charts
  components/dashboard/tabs/  # One file per dashboard tab
  hooks/                  # Data fetching hooks (useAIBotTracking, useAnalytics, etc.)
  pages/                  # Public marketing pages + Dashboard + Auth
  integrations/supabase/  # Auto-generated client and TypeScript types

supabase/
  functions/              # Edge Functions — one folder per function
  migrations/             # Sequential SQL migrations

public/
  spa-tracking.js         # Embeddable tracking script for external sites
  cortiq-server.mjs       # Server-side AI agent adapter (Next/Netlify/Node)
  cloudflare-worker.js    # Server-side AI agent adapter (Cloudflare)
```

---

## Key conventions

### Page loading
In `src/App.tsx`, logged-in and other client-only pages are `lazy()` so marketing visitors never download the dashboard.
Prerendered pages stay static imports: a lazy one breaks hydration.

### Dashboard tabs
Each tab in `src/components/dashboard/tabs/` is a self-contained component receiving `selectedSite` as a prop. Data fetching happens inside the tab via a dedicated hook in `src/hooks/`.

### Edge Functions
All Edge Functions live in `supabase/functions/`. They use `Deno.env.get()` for secrets — never hardcode. Public endpoints (tracking, consent) have `verify_jwt = false` in `supabase/config.toml`.

### Database
All tables have Row Level Security enabled. Company isolation is enforced at the DB level — never rely solely on application-layer filtering. Use `site_id` and `company_id` consistently.
New migration versions come from `node scripts/next-migration.mjs [name]` (today UTC, after the latest) — never "latest + 1 day"; `tests/foundation/migration-dates.test.mjs` rejects invalid or duplicate versions and, from 2027, future-dated ones (the applied chain up to 2026-12-31 is never renamed).

### Environment variables
Frontend vars are prefixed `VITE_`. Only the anon/publishable key goes in the browser — the service role key is Edge Function only.

---

## AI bot classification

CortIQ classifies AI traffic into three categories — this is the core differentiator:

### Heatmaps
- **Click heatmaps** — tracked via `interaction_type: 'click'` events in `heatmap_data` table
- **Scroll depth heatmaps** — tracked via `interaction_type: 'scroll'` at 25/50/75/100% milestones. `ScrollDepthChart.tsx` renders the funnel visualization.

### AI bot classification

| Category | Examples | Interpretation |
|----------|----------|---------------|
| Training Crawlers | GPTBot, ClaudeBot, CCBot | Infrastructure cost, no referral value |
| Agentic Fetches | ChatGPT-User, Claude-User, Perplexity-User (in-browser agents like Comet send stock Chrome UAs — JS-signal heuristics only) | Real user intent, track and convert |
| Citation Crawlers | PerplexityBot, YouBot, DuckAssistBot | AI search indexing, visibility signal |

Canonical registry: `supabase/functions/_shared/ai-bot-registry.ts` (used by `ai-bot-tracker` and `cloudflare-ingest`). Frontend, `src/ontology/agents.ts` and marketing pages import it via `src/lib/aiBotRegistry.ts` — never keep a separate bot list. `tests/foundation/marketing-bot-claims.test.mjs` fails if a public page names a bot the registry does not classify.
robots.txt-only tokens (`Google-Extended`, `Applebot-Extended`) never arrive as a User-Agent: they live in
`ROBOTS_TXT_ONLY_TOKENS`, never in `AI_BOT_REGISTRY`, and copy must not claim we see their visits. A new registry
name must also be added to `AGENT_UA` in the four server adapters (`tests/foundation/server-adapters.test.mjs`).

### Agent ontology → generated SQL (added 2026-11-28)
- `supabase/functions/_shared/agent-ontology.ts` is the master for bot classes and visitor types: `AGENT_CLASSES`
  (tree), `OTHER_BOTS` (non-AI bots; AI bots come from the registry), `VISITOR_TYPES` (stored values per table →
  classes), `classifyAgent`/`visitorTypeFor` (used by `cloudflare-ingest`). `src/ontology/agents.ts` and
  `BOT_CATEGORY_META` derive from it.
- `scripts/gen-ontology-sql.mjs` generates `*_ontology_sync.sql`: `bot_catalog` rows + `match_order`, the
  `bot_catalog.category` CHECK (leaf classes), the `unified_visitors`/`cloudflare_traffic` visitor_type CHECKs and the
  `company_integrations.integration_type` CHECK (from `src/ontology/integrations.ts`). After any change to the
  registry, the ontology or integration instances: run the script and commit the new migration. `npm run build`
  starts with `--check` and `tests/foundation/ontology-sql.test.mjs` fails on drift. Never edit a sync migration.
- `bot_detections.bot_category` keeps old values (`ai_agent`, …) on rows from before the sync; it has no writer.

---

## Conversion & Attribution (added 2026-06-24)

Five features that make CortIQ the single source of truth for paid conversion measurement — motivated by the common GA4 + Google Ads + HubSpot attribution gap problem.

### 1. First-Party Click ID Capture
`public/spa-tracking.js` captures `gclid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id` from URL params. Only stored when `marketing` consent is given. Persisted in `sessionStorage` and passed to `visitor-identification` edge function, which writes to `unified_visitors`.

**GDPR gate:** `hasMarketingConsent()` in tracking script — no click IDs captured without explicit marketing consent. In `eu_strict` jurisdiction, skipped automatically.

### 2. Conversion Goal Health Monitor
`src/hooks/useConversionGoalHealth.ts` — flags misconfigured goals:
- `fires_too_often` — firing rate >30% of sessions (e.g. `user_engagement` wrongly set as a goal)
- `silent` — zero conversions in 30 days (broken tag)
- `duplicate_primary` — multiple Primary goals corrupting Smart Bidding signal

Shown inline in `ConversionGoalsConfig.tsx`. Each goal now has a Primary/Observation toggle.

### 3. Form Auto-Discovery with GUID Detection
`supabase/functions/form-detector/` extended to detect HubSpot form GUIDs (`hs_context` input parsing, `data-form-id` attributes) and Gravity Forms. Results written to `form_registry` table. `FormDiscoveryWidget.tsx` shows "X forms found, Y unidentified" in the Forms tab.

### 4. HubSpot Lead Quality Feedback Loop
Full pipeline: HubSpot CRM → CortIQ → Google Ads Enhanced Conversions.

- `supabase/functions/hubspot-lead-webhook/` — receives `contact.propertyChange` webhooks, validates HubSpot HMAC signature, SHA-256 hashes email immediately, updates `conversion_events` with `lead_quality` + `quality_value` (Priority=300, Qualified=100, Challenge=0)
- `supabase/functions/google-ads-quality-upload/` — daily batch upload of Priority/Qualified leads as click conversions (`uploadClickConversions`, `orderId` = conversion id) to the "Import from clicks" conversion action picked in Settings → Integrations → Google Ads (`google_ads_connections.conversion_action_id`); sites without a picked action are skipped with `no_conversion_action`. Only uploads leads where `click_id_consent_given = true`
- `HubSpotIntegrationWizard.tsx` — 5-step setup wizard in Settings → Integrations → HubSpot
- `src/hooks/useLeadQualityPipeline.ts` — pipeline status (pending / uploaded / skipped counts)

**GDPR:** `hashed_email` column stores SHA-256 only — raw email never touches CortIQ. Upload skipped if no marketing consent on original session.

Webhook endpoint: `https://[project].supabase.co/functions/v1/hubspot-lead-webhook?site_id=[uuid]`
Upload function: `google-ads-quality-upload` — requires a Google Ads connection with an account and a conversion action picked.

### 5. Attribution Gap Dashboard
`src/components/dashboard/tabs/AttributionTab.tsx` (Ads → Attribution Gap) — three-column view comparing CortIQ conversions vs HubSpot quality MQLs, gap %, and Enhanced Conversions upload status. `src/hooks/useAttributionGap.ts` aggregates from `conversion_events`.

### New tables
| Table | Purpose |
|---|---|
| `form_registry` | Auto-discovered forms with provider GUIDs and user-assigned labels |
| New columns on `unified_visitors` | `gclid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`, `click_id_consent_given` |
| New columns on `conversion_events` | `gclid`, `hashed_email`, `lead_quality`, `quality_value`, `upload_status` |
| New columns on `sites` | `hubspot_quality_property`, `hubspot_lead_webhook_enabled`, `google_ads_customer_id` (the webhook secret is sealed in `site_secrets`) |

### GA4 import target (2026-12-16)
`ga4-import` writes `external_conversions_daily` (one row per GA4 day = vendor day, event, source/medium, device,
masked path) through `replace_external_conversions`: a re-import replaces its day range. Runs are logged in
`external_import_runs`. `conversion_events` refuses `event_type = 'ga4_import'` (CHECK); `ga4-import-target.test.mjs`
fails if any code mentions it. Retention: `measurement_intel_retention()` (site cutoff; runs 400 days).

### RLS convention
All new tables use: `site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`. Edge Function writes use `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS).

---

## Aggregate measurement & pixel readiness (added 2026-10-30)

Spec: `docs/superpowers/specs/2026-10-29-aggregate-measurement-and-pixel-readiness-design.md`.

- **Opt-in per site** (`sites.aggregate_measurement`, default false; Settings → GDPR → Configuration → Tracking mode). Counts page views,
  visits, daily visitors, sources/UTM and form/page-visit goals **without consent**.
- **Browser:** `src/lib/aggregate-beacon.js` — no storage, no IDs, no fingerprint signals; honours explicit refusal and
  GPC. Inlined by the install snippet when enabled; bundled in the WP plugin as `assets/cortiq-aggregate.js`.
  `spa-tracking.js` is unchanged and still waits for consent.
- **Server:** `aggregate-hit` Edge Function → daily-salted SHA-256 of salt|site|IP|UA → `ingest_aggregate_hit`.
  Bot defences: the RPC drops new direct visitors beyond 3 per page per 10 s and counts them in
  `aggregate_filtered_daily` (`20261107000001_aggregate_bursts_and_engagement.sql`).
- **Engagement (GA4 definitions):** the beacon sends `{kind:'engagement', ms}` (foreground time) at 10 s, on hide/pagehide
  and before SPA views. Engaged visit = ≥10 s, ≥2 page views or a conversion → `aggregate_sources_daily.engaged_visits`
  and `engagement_ms`. Rate = engaged/visits, per visitor = engaged/visitors, avg time = engagement_ms/visitors.
  Day key = salt day = visitor-hash day = the site's local day (`site_day`, `20261231200014`): one salt per site and
  day in `aggregate_site_salts` (`aggregate_site_salt()`; a UTC site reuses the legacy `aggregate_salts` value). Salts
  and `aggregate_visitors` are deleted once that local day has ended (`aggregate_retention`, cron every 15 min); a
  timezone change deletes the site's salts and visitor rows at once; rows hashed with a legacy UTC salt
  (`aggregate_visitors.utc_salt`) go when the UTC day ends. Copy says "when the day ends", never a local
  midnight claim.
- **Reads:** `get_aggregate_summary(site, from, to)` (RLS, SECURITY INVOKER). Overview shows it when enabled.
- **Pixel readiness:** `src/lib/pixelReadiness.ts` + `PixelReadinessCard` (Ads → Attribution, Conversion Goals).
  Effective conversions = aggregate (consent-free) conversions × banner acceptance; conversions counted from
  consented sessions are used as they are, never multiplied again. Thresholds ~30/~50 per 30 days are a rule of thumb.
- **Consent signals:** a Consent Mode *default* of denied = no choice yet (counted); an *update* to denied, banner or
  Cookiebot refusal, or GPC stops the beacon. Server-side, `_shared/aggregate.js` masks emails/IDs/tokens in paths
  (`:id`) and drops them from UTM and form goal values. Daily totals follow site retention (default 365 d) in
  `run_data_retention()`; `api_key_usage` IP/UA are cleared after 90 d.
- **Copy rule:** "designed to not require consent" — never "GDPR-compliant without consent" or "no banner needed".
  Legal review (jurist agent + DPA 1.4) before any public claim.

---

## Pinned installs with SRI (added 2026-11-11)

- Opt-in in the install snippet: loads `/v/<version>/cortiq.js` and `consent-banner.js` with `integrity` +
  `crossorigin="anonymous"`. `public/v/.htaccess` sends the CORS header the browser requires.
- `scripts/pin-tracker.mjs` (in `npm run build`) copies the files into `public/v/<version>/` the first time a
  version builds and writes `src/lib/sri-manifest.json`. Both are committed and never change afterwards.
  **Any change to `cortiq.js` or `consent-banner.js` needs a shared version bump**, or the build fails.
- A release that fixes a security issue in the tracker or banner: set `securityFix: true` on that version in the
  manifest. Sites whose last copied snippet was pinned to an older version (`sites.sri_pinned_version`) get a
  warning in the snippet setup.
- Every `public/v/` directory must stay on the server: deleting one blocks tracking on sites pinned to it.

---

## CSP on cortiq.se (added 2026-11-17)

- `public/.htaccess` and `public/api-docs/.htaccess` send an **enforced** Content-Security-Policy. `script-src` is `'self'` +
  build-time hashes of inline scripts (`scripts/csp-hashes.mjs`); never add `'unsafe-eval'`, `'strict-dynamic'` or a
  third-party script host without SRI. A new external `fetch` target needs a `connect-src` entry.
- Violations go to the `csp-report` Edge Function (report-uri + Reporting-Endpoints) → `csp_reports`, counted per day,
  service role only, 90 days. Check it after every deploy: `select * from csp_reports order by last_seen desc`.

---

## Cookieless session storage (added 2026-11-12)

Spec: `docs/superpowers/specs/2026-11-12-cookieless-session-stitching.md`.

- Cookieless mode (5.5.14+) keeps `cortiq_session_id` + `cortiq_session_expires` in sessionStorage **after analytics
  consent**, same keys as full mode, so a visit survives full page loads in the tab. Withdrawal removes both.
- Opt-out: `sessionStorage: false` / `data-session-storage="false"` (WP: "Memory only") keeps the id in memory; every
  full page load is then a new visit. Snippet-only; not stored server-side.
- Never cookies or localStorage in cookieless mode; click IDs stay marketing-gated (off in cookieless).
- Copy: "sessionStorage after consent" — never "nothing stored" for cookieless, never "no consent needed".
- Phase 2 (not built): daily-salted server hash, consent-only, after jurist review + DPA 1.6.
- **Owner of the mode: `sites.tracking_mode`.** The server enforces it (visitor-identification and record-conversion
  refuse, track-event skips the reported-channel config for `cookieless`). The snippet's `data-cookieless` and the WP
  plugin's `tracking_mode` option are client copies: the snippet setup writes `sites.tracking_mode` when the policy is
  confirmed; the WP option is not synced yet (the tracker does not report its mode, so a mismatch is not detected).

---

## Uptime monitoring (added 2026-11-17)

- `site-uptime` Edge Function, pg_cron every 5 min (`20261130000001_site_uptime.sql`): fetches each active site's
  home page (`_shared/uptime.ts`, UA `CortIQ-Uptime/1.0`, SSRF-guarded) → `record_uptime_check()`.
- Alerts in `uptime_alerts` after the same problem in two checks in a row: `down` (no answer, timeout, HTTP error —
  e.g. a host suspension) or `snippet_missing` (page loads but the snippet seen there before is gone; sites that
  load CortIQ from their own JS bundle never get it). Bot challenges, 401 and 429 are inconclusive and change nothing.
- Shown in Overview/Alerts (red, above pipeline alerts); emailed to the owner on open and recovery when the owner
  turned it on (`weekly_report_settings.alert_emails`, default false, Measurement health → Emails) and `RESEND_API_KEY` (+ optional `ALERT_EMAIL_FROM`) is set — same secrets as pipeline-freshness.
- **Emails are OFF until Resend is set up** (as of 2026-11-17). Each run writes `alert_email_status.configured`; while
  false, the Alerts tab and every open alert show the setup steps (`EMAIL_SETUP_STEPS` in `_shared/uptime.ts`):
  1. Resend (the SentriSK account is fine): API key with Sending access, restricted to cortiq.se.
  2. Resend → Domains → add cortiq.se; add its DKIM/SPF/MX records at Loopia; wait for Verified.
  3. `supabase secrets set RESEND_API_KEY=re_… ALERT_EMAIL_FROM="CortIQ <alerts@cortiq.se>"` — picked up within 5 min.
  Free plan: 100 emails/day, shared with SentriSK.
- The 36 h pipeline-freshness rule stays for "site up, tracking broken". An hourly data-silence rule was backtested
  2026-11-17 and rejected: ~5 false alarms/month and still 16 h late on ekonom.biz.

---

## GTM container audit (added 2026-11-17)

Spec: `docs/superpowers/specs/2026-11-17-gtm-container-audit-design.md`.

- Public page `/gtm-audit/`: the visitor drops a GTM export (JSON, ≤5 MB) and `_shared/gtm-audit/audit.ts` runs **in the
  browser**. The file is never sent anywhere; `tests/foundation/gtm-audit-page.test.mjs` fails if the page UI calls
  `fetch`/`sendBeacon`.
- Engine: `parse` → `tagInfos` (vendor via the tracking-vendors registry, `gallery-map.ts`, template permissions,
  Custom HTML URLs; consent from triggers and consent settings) → 9 rules (`gtm.*`) + a migration class per tag.
  Evidence level is always "configuration" — never claim a tag fires.
- Engine v2 (2026-11-20, spec `2026-11-20-gtm-audit-destinations-dependencies-design.md`): `destinations.ts`
  (IDs per tag → `gtm.multiple_destinations`, "Sends to"), `dependencies.ts` (sequence/event/consent tool certain;
  global/cookie/regex possible → `gtm.dependencies`, "Relied on by", and a certain dependent turns `remove` into
  `review` except UA), `fragile.ts` (`gtm.fragile_dom`). Shared refs in `refs.ts` (variable chains ≤5 levels).
  User regexes from the file run only when short and simple; the rest count as `possible`.
- Engine v3 (2026-11-20, spec `2026-11-20-gtm-audit-conversion-rules-design.md`): 15 rules. One conversion definition
  in `conversions.ts` (awct, or a registry vendor whose event text matches `CONVERSION_RE`), used by `migrate.ts` and
  `rules/conversions.ts`: `gtm.conversion_on_every_page` (unconditioned page trigger or all-page group),
  `gtm.conversion_double_count` (one trigger, one vendor, ≥2 different events/labels; Primary/Secondary is not in the
  export), `gtm.enhanced_conversions_off` (manual: automatic EC in Google Ads is not in the export; EC needs marketing
  consent + a privacy policy mention). Parked: HubSpot form GUIDs vs `form_registry` — needs a logged-in entry point,
  the public page must never fetch.
- Destination IDs are shown in full on the page and in the local export, never in stats.
  **Deploy order:** redeploy `gtm-audit-stats` before the dist FTP, or newer stats (new keys, `v: 2`/`v: 3`) are rejected.
- Counters: `stats.ts` whitelist → `gtm-audit-stats` (public, rate-limited) → `gtm_audit_stats_daily` (service role only).
  New keys must go through `validateStats`; never add names, IDs, domains or URLs.
- Sample report: `node scripts/gtm-audit/sample-report.mjs` after any engine change (freshness test). The sample
  container is synthetic — never use a real customer's export in fixtures, samples or tests.
- New vendor in GTM: add it to `_shared/tracking-vendors.ts` (and `gallery-map.ts` for a gallery template).

---

## Jurisdiction rule engine (added 2026-11-20)

Spec: `docs/superpowers/specs/2026-11-18-jurisdiction-aware-measurement-design.md`. Plan: `docs/superpowers/plans/2026-11-20-jurisdiction-phase3-rule-engine.md`.

- **One engine:** `supabase/functions/_shared/jurisdiction/` (`decide()`), read by the Edge Functions through
  `_shared/jurisdiction-edge.ts` and by the dashboard through `src/lib/jurisdiction.ts`. Never a second copy.
- **Rules:** only `approved_internal` and above apply on customer sites; `draft`/`reviewed_agent` only on admin-flagged
  test sites (`jurisdiction_test_sites`). Without an approved rule the baseline applies: opt-in for every purpose.
  Approving a rule is its own reviewed commit with a jurist review; legal text in a rule is a hypothesis until then.
- **The server decides; in phase 3 the customer can only tighten** (`site_jurisdiction_tighten`: `opt_in` / `off`).
  Relaxing goes through `jurisdiction_exceptions` (max 12 months; no write path in phase 3). Decided 2026-11-20 for
  phase 4: the customer may relax any non-floor rule on its own documented assessment (spec, "Decisions 2026-11-20").
  Hard floors never relax: GPC stops sharing purposes, EU cross-site identifiers need opt-in.
- **The customer's own Off applies now** (decided 2026-11-20; GDPR art. 28(3)(a) instruction): a purpose set to `off`
  drops that purpose's data in every wired function whatever `JURISDICTION_ENFORCE` says (logged `enforced = true`).
  Every collector is wired since 2026-12-24 (`NOT_YET_WIRED` is empty); a new one must be wired or listed there.
  Off is read from the policy (not decide()'s reason) and fails closed if decide() throws. The policy is cached 60 s
  per isolate with a 1.5 s RPC timeout (failure = safe default, no Off); ledger, decide and log stay in the background.
- **Opt-in and market rules stay shadow:** every ingest function logs its decision to `jurisdiction_decisions_daily`
  (daily counts only, country from signed edge geo only, 400 days). `JURISDICTION_ENFORCE` (`all` or a comma list of
  function names) turns dropping on for them. store-consent always logs, never blocks, not even on Off. Flip only per
  `docs/runbooks/jurisdiction-enforcement.md`.
- **Server-side agent measurement** (server-hit) has purpose `agent_measurement` (was `security`; migration
  `20261208000001`) under rule `all.agent_measurement.server_log` (`allowed_unless_opt_out`, draft). It honours
  `Sec-GPC: 1` as an objection by automated means (art. 21(5)), an extra route next to the customer's own channel: the
  adapters (`cortiq-server.mjs`, Cloudflare Worker, PHP adapter, WP plugin 5.5.20+) do not send such a request at all.
  server-hit still discards a hit sent with `gpc: true` (own integrations); no field = no objection. cloudflare-ingest
  does the same; import-server-logs skips JSON log lines with `gpc: true` or `sec_gpc: "1"` (`objected_lines`).
  Honeypot hits from UAs the registry does not classify are stored as a signal only (no IP, UA, geo or referrer).
- **Copy:** "CortIQ's technical defaults, not legal advice" (`DISCLAIMER`). Avoid implying that the defaults eliminate
  legal requirements, replace compliance obligations, or remove the need for consent mechanisms.
- Phase 6 slice: `coverage_by_country`, `consent_acceptance_by_country_lang` (banner sends `banner_lang` from 5.5.19),
  `aggregate_goal_countries_daily`, `assessPixelReadinessByCountry` (Consent → Impact).

---

## Privacy Intelligence engine (added 2026-12-03)

Spec: `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` §7 (branch `docs/privacy-intelligence-spec`).

- Purposes `ad_measurement` and `ad_personalization` (= v2 `retargeting`) are report-only: no collector uses them, so
  `COLLECTOR_PURPOSES` (tighten controls, geo-check, market pages) lists the five wired ones. Enhanced Conversions is
  method `hashed_contact`, never a purpose; `isEnhancedConversions()` needs hashed_contact evidence (AC9).
- `METHODS` (`_shared/jurisdiction/methods.ts`): a method-scoped law rule applies only when the caller names the method.
- Vendor terms: `VENDOR_TERMS_PACK` (`vendor-terms.ts`, five Google drafts), never relaxable; `decideLayers()` returns
  `{ law, vendorTerms, recommendations, result, decidingLayer }`. UK/CH consent signals = "CortIQ recommendation".
- `assessRoom()` (§7.7 preconditions) and `selectRequirements()` (§7.6 catalogue) are report only; runtime `decide()`
  is unchanged and nothing is relaxed. Room wording is provisional until lawyer question L3.
- `PURPOSES` and `METHODS` reach SQL through `scripts/gen-ontology-sql.mjs` (purpose CHECKs, `is_jurisdiction_method()`).

---

## Privacy Intelligence registries (added 2026-12-03)

Spec: `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` (§4, §5.4, §6, §13a). Pure code, no SQL yet.

- **Cookie registry** `_shared/cookie-registry.ts` is the only cookie list: `tracking-vendors.ts` reads each vendor's
  `cookies` from it (`cookiePatterns`) and cookie-scanner looks names up in it. First match wins (vendor order). Unknown
  name = `null`, never `necessary` (cookie-scanner alone keeps its legacy "manual categorization needed" row).
  `documented` = vendor's own published lifetime with source + checked date, else null. Identity = `cookieKey()`
  (name@domain+path[#partitioned]); name-only matching is for lookup only.
- **Vendor privacy** `Vendor.privacy` (§6.4): null = unknown, shown as unknown; only verified values. `ipProcessing`
  lists purposes per date/market and an optional `condition` (GA4: `google_ads_link`; counted only when the caller
  passes it as met) (`ipProcessingPurposes`); Google's mirrors `google.ip_based_ads` (test keeps them equal).
- **Attribute catalogue** `_shared/privacy-intel/attributes.ts`: source/subject kinds, value types, `shareable`,
  `contextKey`. PR 3 generates the `privacy_facts` CHECKs from it.
- **Comparison** `_shared/privacy-intel/differences.ts`: `compareFacts` → match / expected_difference (catalogued rule
  with source) / configuration_mismatch / conflict / not_comparable (`different_context`: same cookie in another state,
  market or browser is never a conflict). No precedence order; drafts never pick a value.
- **CMP categories** `_shared/cmp-categories.ts`: site configuration decides which categories exist; default-map entries
  are labelled (`default_mapping`). A custom group whose name hits the literal en/sv keyword map gets those purposes as a
  guess (`mapping: 'group_name'`, always `checkManually`); a default group whose name suggests other purposes is also
  flagged `checkManually`. Only a group with no keyword hit gets no purpose (`unknown`). `bundledChoices` = "Several
  purposes under one choice — needs review" (PTS source), never a verdict.
- **Policy terms** `_shared/privacy-intel/policy-terms.ts`: sv + en aliases, literal whole-word matching, weak aliases
  and other languages → `check_manually`. Every `requiredConcepts()` id must resolve (test).

---

## Context privacy risk (added 2026-12-12)

Spec: `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md`. Phase 2 (probe fields + public report
section) and phase 3 (logged-in view, gated to test sites) built.

- Two axes: observation class (`preexisting_cookie` 1, `unknown_identifier` 2, `request_before_consent` 3,
  `tracking_before_consent` 4, `sensitive_transfer`) × context (page sensitivity, `VendorPrivacy.recipientRole`,
  identifier). `privacy-intel/risk.ts` `assessRisk()` is the only level function; `RISK_RULES_VERSION` travels with
  every assessment. Unknown role = own purposes; consent never lowers `sensitive_transfer` (art. 6 ≠ art. 9(2)(a)).
- `privacy-intel/sensitivity-terms.ts`: literal sv+en art. 9 terms on path/title/h1; strong = suggestion (customer
  confirms), weak or other language = check manually; `sites.sensitive_industry` preset (phase 3) confirms all pages.
  No party or religious community names.
- `privacy-intel/observation-classes.ts` `assessPage()`: page leak = the vendor's sourced `pageParams` in the request,
  or a full-URL referrer policy; no `pageParams` = "cannot determine", never "not sent". Evidence never holds values.
- The probe records `pageMeta` (title/h1 ≤200 chars, masked; lang; effective referrer policy) and per-state
  `identifiers` (`{longLived, highEntropy}` only — values never leave the probe). Both sanitisers call
  `makeSanitiser().sanitisePageMeta`; the parity test keeps them equal.
- Public Tracking Check: `summary.risk` (`tracking-check/risk-section.ts`, `RiskSectionView`) shows levels 1–4 only.
  Sensitivity, level 5, terms and categories never reach it (`tracking-check-risk-section.test.mjs`).
- Partial consent states count the category not accepted as "without consent"; a first-party `/g/collect?tid=G-…`
  is GA4 (server-side tagging).
- Copy: "CortIQ's technical risk assessment" + `RISK_DISCLAIMER`; never a legal verdict.
- Phase 3 (logged-in): `sites.sensitive_industry` (preset), `site_sensitive_paths` (customer decisions + CortIQ term
  suggestions; customers insert only confirmed/rejected, the trigger stamps `decided_by`/`decided_at`; a rejected row is
  never re-suggested), `tracking_check_owner_risk` (one row per run, owner-only, never in `summary`). The worker links a
  run to a site by `user_id` + host (`site-match.ts`, exactly one match). Owner UI: Setup → Sensitive pages and the
  section under the report on the signed-in run page; never in the shared report (`owner-risk-boundaries.test.mjs`).
- **Gate until lawyer CR-L14/CR-L15/CR-L16** (renamed 2026-12-24: L14–L16 are other questions in the policy-builder spec)**:** all of it only for sites in `privacy_risk_test_sites` (admin, via SQL:
  `insert into privacy_risk_test_sites (site_id) values ('<uuid>')`); `privacy_risk_enabled()` guards RLS and the UI.
- Event names: GA4 `en` only (`EVENT_NAME_PARAM`); Meta `ev` is masked by the sanitiser and not checked (needs a term
  matcher in the probe). Only `eventName: true` + category is stored, never the name.
- Copy in `privacy-intel/owner-copy.ts`; required scope line "N pages tested. Sensitive pages not tested are not
  included."; never "no sensitive transfers".

---

## Measurement health & conversion alerts (added 2026-11-19)

Spec: `docs/superpowers/specs/2026-11-19-measurement-health-design.md`.

- `get_measurement_health(site)` (SECURITY INVOKER) → checks (uptime, pipelines, goals, goal health, consent rate,
  conversions) + a 7/28-day signal inventory. Sentences live in `_shared/measurement-health.ts`. The "Alerts" tab
  (value `alerts`) is labelled "Measurement health".
- Tracker version: `site-uptime` reads `/v/<x.y.z>/cortiq.js` or `cortiq*.js?ver=` from the home page into
  `site_uptime.snippet_version`; the UI compares it with `src/lib/sri-manifest.json`.
- `conversion_alerts`: `goal_silent`, `form_zero_completions`, `form_abandon_spike`, run hourly from `pipeline-freshness`
  via `check_conversion_alerts()`. Thresholds in SQL and `_shared/conversion-alerts.ts` (test keeps them equal).
- Missing data is never shown as zero (2026-12-07, `20261231200017_measurement_gaps.sql`): aggregate sites get the
  `aggregate_engagement` check (≥ 50 visits in 7 days, else `unknown`; no engagement time = `warning` with
  `confidence` `suspected`, or `confirmed` only when `snippet_version` < 5.5.9; `measured_since` = method change date).
  `get_aggregate_summary` returns `source_days`/`engagement_days` → "Not measured" / partly measured in
  AggregateOverview. AI visits with no source in the period (no server hits, no consented visits) → "Not measured" /
  "Not comparable" (`src/lib/aiMeasurement.ts`).
- Adaptive traffic baseline (2026-12-07, spec `2026-12-07-adaptive-traffic-baseline-design.md`, shadow mode, pilot
  sites in `traffic_baseline_pilot_sites` only, ids inserted by hand, never committed): nightly `traffic-baseline`
  function → `traffic_baseline_daily` (versioned key, `METHOD_VERSION` in `_shared/traffic-baseline/model.ts`). Labels
  are estimates; raw numbers never change. Bot pageviews on aggregate sites count as `bot:<class>` in
  `aggregate_filtered_daily` (`filtered_hits` stays burst only). GPC is never a model input (T13).
- AI insights cite server facts as `{{mN}}` (`_shared/insight-facts.ts`); `validateInsight` rejects bare digits,
  one retry, then the insight is dropped (`agent_runs.data_snapshot.rejected`). Facts are in `data_snapshot.facts`.

---

## Measurement Intelligence (added 2026-12-16)

Spec: `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md`. Plans: `docs/superpowers/plans/2026-12-16-measurement-intelligence-*.md`.

- **Change log:** `site_change_log`, written only by triggers (`log_site_setting_changes(cols…)` on `sites`,
  `gdpr_settings`, `site_uptime.snippet_version`; `log_jurisdiction_tighten_change` on `site_jurisdiction_tighten`).
  A new setting worth explaining a data change = add it to the trigger's column list and argument list, and to
  `CHANGE_SERIES` in `_shared/measurement-intel/series.ts` (`site-change-log.test.mjs`). Goals are logged as a diff,
  never selector values; never log contact emails, URLs, IDs or free text.
- **Read path:** `site_changes` view (SECURITY INVOKER) = the change log + `ga_property_changes` (time only; owners
  have a column grant on `site_id, changed_at`), legal profile (country/markets, never answers), policy confirmations
  (never the URL), server log imports (never the file name), `external_import_runs`, `aggregate_enabled_at`,
  `reported_channel_enabled_at`. The diagnosis and tools read only this view.
- **Series:** `get_measurement_series(site, series, from, to, subject)` → `(day, value, denominator, coverage)` per
  site day. `coverage`: `measured` / `not_measured` / `unknown`; value is null unless measured, never a stand-in 0.
  Keys = `SERIES_KEYS` (test). A down alert makes a day `not_measured` only when it covers the whole local day.
- **Quality periods:** `measurement_quality_periods` (service role writes; owner reports never `confirmed_fault`).
- **Evidence:** one shape, `_shared/measurement-intel/evidence.ts`; inferred evidence is never `confirmed`.
- **Detector (PR 2):** `measurement-intel` Edge Function, cron hourly at :47 (`x-cron-secret` from Vault,
  `measurement_intel_cron_secret_matches`). `runOnce()` (`_shared/measurement-intel/run.ts`): recover → claim →
  `evaluateSiteDay()` → apply, over a `Store` (`supabase-store.ts`; tests and the backtest use `memory-store.ts`).
- **Run contract (§7.4):** `measurement_intel_runs`, one row per site day and version. RPCs `mi_recover_stale_runs`,
  `mi_claim_site_days`, `mi_apply_site_day` (one transaction; raises when the attempt is not the current one),
  `mi_fail_run`. One running run per site, stale after 15 min, failed after 3 attempts, at most 3 days of catch-up,
  oldest first, never today or a day before its collectors' settle hours.
- **Baseline:** every number is in `thresholds.ts` (`DETECTOR_VERSION`). Bonferroni cut over the site's family of tests;
  after a `MATERIAL_SETTINGS` change on day c, [c, c+6] is scored on the old baseline and from c+7 only new-method
  days count (`insufficient_history` until there are enough). `not_measured`/`unknown` days never count.
- **Diagnosis:** `diagnosis.ts` is deterministic (`DIAGNOSIS_RULES_VERSION`); the §8 guards each have a test.
  History is append-only (`measurement_incident_diagnoses`, `current_diagnosis_id`). Time overlap alone never groups.
  `confirmed_fault` needs evidence with `direct: true` (`mi-confirmed-fault.test.mjs`).
- **Siblings:** a sibling is "steady" only if it holds against its last 28 undisturbed days and against the days before
  them; otherwise a lasting traffic drop is headlined as a measurement fault (2026-12-24). No answer is better than that.
- **Shadow until the gate:** `visible_to_owner` is false; owners see no anomaly, incident, diagnosis or incident quality
  row; admins (`has_role`) see all. No email, AI call or notify column. Bump a version on any rule change.
- **UI so far:** `CoverageDays` (Measurement health; `get_measurement_series` coverage per day, visible to owners) and
  `ShadowIncidents` (platform admins only until the gate). Wording in `src/lib/incidentCopy.ts`: no exact count or percentage below 5.
  `IncidentCard` shows the chart, evidence for and against, and a next step; a weekly-method count is labelled "in 7 days".
- **Gaps in ordinary charts:** `get_data_quality(site, from, to, series[])` + `src/lib/dataQuality.ts`. A day without
  measurement is `null` (a break in the line, empty in the export), and no percentage change is shown when over a tenth
  of either period was not measured. Used in Overview `KpiRow`; use the same helpers for any new per-day chart. Totals
  (Forms, Consent → Impact) use `missingDays` + `MeasurementGapNote`, and `NotMeasured` when `neverMeasured` is true.
- **Backtest:** `node scripts/measurement-intel/backtest.mjs --synthetic --inject [--split dev|validation|test]`
  (CI fixture in `tests/measurement-intel/fixtures/`). Splits 60/20/20 by time; the test split once per version.
  Real data: `export-series.mjs <site> <from> <to>` writes to `MI_DATA_DIR`, which must be outside the repo; real
  exports, labels and reports are never committed. Known limitation: the 28-day fallback (before six same-weekday
  weeks) can flag weekend days on sites with a strong weekly pattern.
- Retention: `measurement_intel_retention()` (cron `25 4 * * *`): change log site cutoff but ≥ 400 days; external
  conversions at the site cutoff; anomalies, incidents (with their diagnoses and quality rows) and other quality
  periods when `day_to` is older than `least(site cutoff, 400)` days; runs after 400 days.
- **Import run contract (PR 1b):** one `running` row per site and source (`external_import_runs_one_running`;
  ga4-import answers 409 `import_running`). A truncated run must pass `p_through` (`replaceThrough`: the day before the
  range when nothing is complete); `complete_through` records it. An older run never overwrites days a newer finished
  run covers (`skipped_days`, status `superseded`). `get_import_coverage(site, source, from, to)` = vendor days.
- **Coverage per collector:** `SERIES[k].collector` (`series.ts`) = the `v_collector` CASE in `get_measurement_series`
  (test). "Another signal" counts only the series' own collector; banner and server-hit zero days are always
  `unknown`; the server adapter ignores `snippet_missing`, a whole-day `down` stops every collector.
- **API key ownership:** `validate_api_key` returns a key only while `sites.user_id = api_keys.created_by`.
- **Evidence v2:** `subject.collector/page/checkKey`, `direct` only for `DIRECT_EVIDENCE_RULES` (observed + confirmed);
  `page` is a path without query or fragment (`evidence-contract.test.mjs`).

---

## Self-reported attribution (added 2026-11-20)

Spec: `docs/superpowers/specs/2026-11-12-attribution-models-and-ai-influence.md` (layer 1.5 + jurist review 2026-11-20).
Plan: `docs/superpowers/plans/2026-11-20-attribution-layer-1-5.md`.

- "How did you hear about us?" → `conversion_reported_channel` (one row per conversion, `ON DELETE CASCADE` from
  `conversion_events`), a fixed category list (`_shared/reported-channel.ts`, SQL `is_reported_channel`; no custom
  labels). Unmapped answers = `other`. RLS on with **no policy** and no grants to anon/authenticated: written only by
  SECURITY DEFINER functions (`record_conversion_event`, `attach_reported_channel`, `apply_reported_channel_hubspot`),
  read only by `get_reported_channel` (SECURITY DEFINER, explicit owner check).
  Migration `20261210000001_reported_channel.sql`. Full mode only (cookieless records no conversions).
- **Two paths, one gate** (`reported_channel_consent_ok`: latest consent row, policy version = `sites.reported_channel_policy_version`):
  HubSpot property (`hubspot-lead-webhook`, marketing consent, hashed-email match, unmatched dropped, never touches
  `upload_status`) and one select/radio form field (tracker 5.5.21+, analytics consent, mapped in the browser, only the
  category is sent; `track-event` hands the field config out, `record-conversion` stores it via `attach_reported_channel`). Raw values are never stored or logged.
  The HubSpot match needs the contact's email in the webhook payload: a plain `contact.propertyChange` subscription
  usually has none, so the customer sends the change from a workflow webhook that includes the email (wizard step 1,
  settings card, GDPR.md). No contact fetch from HubSpot is built.
- **Never leaves CortIQ and aggregate only:** not in Google Ads upload, GA4, AI insights, public API or MCP; the dashboard
  reads only `get_reported_channel`: ranges ≥ 7 whole days, counts 1–4 → "fewer than 5", complementary suppression
  (one hidden leaf in a group hides the next smallest → `hidden`), totals rounded to 5, one answer per visit and
  category. `observed_channel` gets the site host (own-host referrer = direct; display/cpm/cpv/banner = other).
  `tests/foundation/reported-channel-boundaries.test.mjs`
  enforces both. UI: `ReportedChannelCard` (Ads → Attribution), `ReportedChannelSettings` (Settings → Integrations).
- Texts: banner (13 languages), Privacy §5A, GDPR.md "Self-reported source", DPA 1.7. WP built-in banner texts and own CMPs
  do not name it — the settings card says so. Jurist-agent check of the banner texts before any customer turns it on.
- Copy: "self-reported source", "what buyers say", "answer rate", "recall, not fact". Never "true source/attribution",
  "dark funnel revealed", "AI assistants drove X", "anonymous", consent-free or compliance claims, or anything about one lead (full list in the spec).

---

## Funnel engine (added 2026-12-17)

Spec: `docs/superpowers/specs/2026-11-29-funnel-engine-design.md`. Plan: `docs/superpowers/plans/2026-11-29-funnel-engine.md`.
Runbook: `docs/runbooks/funnel-engine.md`.

- `session_events` (monthly partitions) is written only by `record_session_event` (service role), from `track-event`
  and `ecommerce-tracking`, in the background and only after the parent write succeeded (consent, Off and the
  jurisdiction gate already applied). No grants to anon/authenticated on `session_events` or `funnel_daily`.
- Reads only through RPCs: `get_funnel_report` / `explore_funnel` (owner check, exploration ≤ 31 days),
  `funnel_report_core` (service role; MCP through the pipeline's site-bound `services.funnelReport`), `get_form_funnel`, `get_ecommerce_summary`.
  `tests/foundation/funnel-boundaries.test.mjs` fails on a direct `from('session_events'|'funnel_daily')`.
- `props`: one cleaner, `_shared/session-event-props.js` (flat, keys `^[a-z0-9_]{1,40}$`, ≤ 1 kB, identifying values →
  `:id`, blocked keys never stored, ecommerce allowlist). Never a second copy.
- A visit = one `tracking_sessions` row. `session_scope = 'page'` (memory-only installs, tracker 5.5.28+) is left out
  of every funnel and counted on the page-scope line; `null` (older trackers) counts as `tab`.
- `funnel_daily` is filled by pg_cron `funnels-hourly` (yesterday + today) and `funnels-nightly` (partitions, last 3
  days, backfill of `backfill_pending` funnels; commits right after creating the partitions, then once per funnel).
  Editing steps bumps `steps_version` and marks the funnel `backfill_pending`; reports read only the current version
  and `run_data_retention()` deletes rows of older versions.
- Days are site days (`site_tz`): reports, exploration, form funnel and e-commerce summary; `funnels-hourly` uses
  each site's local today, `funnels-nightly` a UTC today and recomputes the 3 days before (covers every zone).
  Migrations `20261231200028`–`200032`.
- Retention: `run_data_retention()` deletes per site and drops a partition only after the longest retention of any site.
- `funnel-analyzer` and `funnel_analytics` are gone; `form_field_analytics` has no writer (drop is a separate change).
- Copy: "visits with consent", "within the same visit", "estimate" for acceptance-rate coverage. Never "all visitors",
  "complete" or "100 %". Legal texts: Privacy 6.4, GDPR.md, DPA 1.9 (jurist review in `docs/legal/`).
- Release gate: no deploy until the foundation tests are green, the branch load test in the runbook is all PASS and the
  jurist review is on file.

---

## Site time zone (added 2026-12-04)

Spec: `docs/superpowers/specs/2026-12-04-site-timezone-design.md`.

- `sites.timezone` (IANA, default `UTC`, trigger rejects abbreviations/offsets) sets report days, like a GA4 property
  zone. Setup → Site settings → "Report time zone"; new sites default to the browser zone.
- **Read RPCs:** header `SET "TimeZone" = 'UTC'` + first initialiser `v_site_tz text := public.use_site_timezone(p_site_id);`
  — then `::date`, `date_trunc('day')` and `p_from::timestamptz` are local. Copy this pattern when redefining any RPC
  in `20261231200013`; `tests/foundation/site-timezone.test.mjs` fails otherwise.
- **TS:** `_shared/site-time.ts` (`dayInZone`, `todayInZone`, `rangeBoundsInZone`, `windowInZone`, `siteTimeZone`),
  reused by `src/lib/siteTime.ts` and the dashboard filters (`timeZone`, `bounds` in the filters context). Never cut
  `toISOString()` to a day in `supabase/functions` for a report day — `site-day-static.test.mjs` has an allow-list
  (vendor API dates, UTC-by-design rollups).
- Aggregate rollups, salts, `aggregate_visitors` and `link_click_counts` use local days since `20261231200014`
  (phase 2); rows written before it are UTC days and are not shifted. Still UTC days by design: Cloudflare,
  GA4/GSC/Ads imports.
- MCP tool windows (`_shared/mcp/tools/common.ts` `windowOf`) and the dashboard files listed in the spec take site days;
  `site-day-frontend.test.mjs` fails on a browser `dateRange` instant or a UTC day cut there. Vendor days
  (GA4/GSC/Bing/Ads, Cloudflare) are labelled with `VendorDaysNote` wherever they are shown.
- A sum of daily uniques is labelled "Daily visitors (sum)", never "unique visitors" (`visitor-labels.test.mjs`).

---

## Sealed secrets (added 2026-12-04)

- Secrets that must be recovered later are stored AES-256-GCM sealed (`_shared/sealed-secret.ts`, `v1:` + base64,
  purpose bound as AAD) under `SECRETS_SEAL_KEY` (32 bytes, base64): GSC refresh tokens
  (`site_google_credentials.refresh_token_sealed`; access tokens are not stored), HubSpot webhook secrets
  (`site_secrets`, service only; the wizard sends the secret to `hubspot-lead-webhook` `_configure`, never returned) and
  Anthropic BYOK keys (`company_secrets.anthropic_api_key_sealed` + `_last4`). Google Ads keeps `GOOGLE_ADS_TOKEN_KEY`.
- Account keys are looked up by `companies.api_key_hash` (`_shared/account-key.ts`); `issue_company_api_key()` hands a
  new key out once.
- The plaintext columns were sealed by a one-off sweep and dropped on 2026-12-10
  (`20261231200010_drop_plaintext_secrets.sql`, `20261231200011_drop_plaintext_secrets_2.sql`). The helpers read
  only the sealed columns; `tests/foundation/sealed-secrets.test.mjs` fails if code names a dropped column again.
- Second round (`20261231200009`): the Bing Webmaster key is sealed in `site_secrets.bing_api_key_sealed` and only the
  `bing-webmaster-data` function (status/connect/data/disconnect, owner check) touches it — the browser never sees it;
  `site_integrations` is service role only. `company_integrations` secrets are one sealed JSON in `secrets_sealed`
  (authenticated reads non-secret columns only). `remarketing_settings.meta_access_token` is dropped.
- Compare-only tokens are stored as SHA-256 hex (`_shared/token-hash.ts`, same as SQL
  `encode(sha256(convert_to(x,'UTF8')),'hex')`): Tracking Check `share_token_hash` (the link is shown once; replace or
  revoke) and `canary_hits.token_hash`. `agent-telemetry` replaces credential-like span attributes with `sha256:` + hex
  (`_shared/redact-attributes.ts`; token counts stay). The plaintext token columns were
  dropped by `20261231200011` (`tests/foundation/hashed-tokens.test.mjs`).

---

## Honest numbers, AI calls, weekly report (added 2026-12-24)

- **Never 0 for an error or missing data.** A failed read renders `LoadError`; no data renders `NotMeasured` with how to
  measure it. Hooks throw database errors. `src/lib/dashboardNumbers.test.ts` has one test per number that was wrong.
- **1,000-row cap:** PostgREST returns at most 1,000 rows whatever `.limit()` says. Count in SQL, or page with
  `_shared/read-all.ts` (server) / `src/lib/readAllRows.ts` (frontend, says so when it stops at 50,000).
- **Claude calls** go through `_shared/claude.ts` only (parameters per model, refusal fallback, cached tokens). Models in
  `_shared/ai-model.ts`, prices in `agent_model_pricing`; an unknown price is "unpriced", never 0. Opus 5.6 requires 30-day
  retention at Anthropic (DPA 1.10); `claude-opus-5-5` does not.
- **Lost page views** are counted in `ingest_failures_daily` and shown under Measurement health.
- **E-commerce:** an order id counts once per site (`data-wfa-order-id`, tracker 5.5.29+); currencies are never summed.
- **Server log import** is sent in parts (`src/lib/logParts.ts`); a part already imported is skipped.
- **Weekly report:** `weekly-report` function, hourly cron, `weekly_report_settings` (opt-in, owner only), days from
  `get_measurement_series`; nothing is sent without `RESEND_API_KEY`.
- **Own site quality:** `npm run test:a11y` and `npm run test:links` on `dist/`, also in CI (`site-quality.yml`). Unknown
  URLs answer a real 404: a new client-only route must be added to the allow-list in `public/.htaccess`.
- Customer-site checks: spec `docs/superpowers/specs/2026-12-24-site-quality-checks-design.md`, not built.

---

## Outgoing webhooks (added 2026-12-22)

- Endpoints are `notification_channels` rows with `channel = 'webhook'` and `config = {"url"}` only (CHECK, https).
  Only the `webhooks` Edge Function (site owner only) creates or changes them; RESTRICTIVE policies refuse browser
  inserts/updates. The signing secret is sealed in `webhook_secrets` (purpose `outgoing-webhook-secret`, service role
  only) and shown once, on create and rotate.
- Sender: `_shared/webhook-send.ts` (https, SSRF check before and after the request, 5 s, no redirects, response body
  never read); `_shared/webhook-dispatch.ts` logs to `webhook_deliveries` (status + error code, 30 days).
  Signature `X-CortIQ-Signature: t=…,v1=HMAC-SHA256("<t>.<body>")`.
- Events = `WEBHOOK_EVENTS`: `uptime.*` from `site-uptime` (independent of Resend), `canary.hit` from `notify.ts`
  (`webhookData` allow-list). Payloads never carry IP, UA, referrer, IDs or tokens (`outgoing-webhooks.test.mjs`).

---

## Link check for customer sites (added 2026-12-24)

Spec: `docs/superpowers/specs/2026-12-24-site-quality-checks-design.md` (phase 1; accessibility waits for the browser decision).

- Owner starts it in Settings → Site quality (`start_link_check()`: only a site CortIQ has measured, one run per 20 h).
  `site-quality` (pg_cron every minute, only while a run waits) works the queue in steps: 1 request/s per host, robots.txt,
  `safeFetch`, max 200 pages and 2,000 addresses. Logic in `_shared/site-quality/`; no page content is stored.
- Broken and server errors need two tries ≥ 10 min apart. `unclear` (401/403/429, bot check, timeout) is "Could not check",
  never broken. Only a finished run closes findings, and only on pages it read (`finish_link_check()`).
- Copy: what was tested and found; no score, no verdict on the site.

---

## MCP tenant isolation (added 2026-12-24)

Runbook: `docs/runbooks/mcp-tenant-isolation.md`.

- `mcp-server` and `public-api` read customer data only through a minted 60 s token with the claim `cortiq_site`
  (`_shared/mcp/mint.ts`, `MCP_JWT_SECRET`); RESTRICTIVE policies `mcp_claim_*` enforce the site. No secret = 503, never
  the service role. A new table or RPC in a tool needs a claim policy or a claim check.
- The last owner of an organization cannot leave or be demoted (`keep_an_organization_owner` trigger).
- A dashboard hook that keeps state in `useState` is remounted per site (`key={selectedSite.id}` in `Dashboard.tsx`).

---

## Consent from other tools, new accounts, export (added 2027-01-02)

- **New accounts:** `companies` rows are created by the trigger `sites_ensure_owner_company`; `track-event` needs one.
- **Consent ledger:** `cookie_consents` and `consent_validations` are written by `store-consent` only (no browser INSERT).
- **Other consent tools:** the tracker (5.5.30+) sends `externalConsent` (Cookiebot explicit answer, or the fields of a Consent
  Mode `update`, never a default) with conversions, purchases and ad clicks → `session_consent_signals` (90 days from the
  latest change). Read only through `readSessionConsentRow` (`_shared/external-consent.ts`): a yes never lifts the banner's no,
  a later no in either place wins. Never in acceptance statistics or self-reported source. Copy: "choice reported by your
  consent tool", never "proof of consent".
- **Export:** `src/lib/siteExport.ts` + `export_site_rows()` (same table list, test): every row or an error, never a part.

---

## Deployment

```bash
npm run build                          # outputs to dist/
supabase functions deploy --all        # deploy edge functions
```

CI/CD is configured in `.github/workflows/` — see the workflow files for required secrets.

---

## Adding a new dashboard tab

1. Create `src/components/dashboard/tabs/MyTab.tsx` — accept `selectedSite` prop
2. Create `src/hooks/useMyFeature.ts` — fetch from Supabase, return typed data
3. Register the tab in `src/components/dashboard/DashboardTabs.tsx`
4. If it needs an Edge Function: add `supabase/functions/my-function/index.ts` and set `verify_jwt` in `config.toml`

---

## Language

- Code and comments: English
- UI copy: English (with some Swedish in older components — migrate to English on touch)
- This file: English
