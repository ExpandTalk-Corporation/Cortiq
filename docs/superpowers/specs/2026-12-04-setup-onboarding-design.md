# Setup onboarding: guide for new sites, status for live sites

Date: 2026-12-04. Status: approved in chat 2026-12-04.

## Problem

`?tab=setup` is the first thing a new user sees, and it shows everything at once: a health check, an "Add website"
form, the site selector with delete, a WordPress plugin block, a Headless/AEM block with made-up endpoints
(`/wp-json/heatmap/v2/track-gdpr`, a Java stub, a dead "Contact Enterprise Support" button), the full snippet
setup, server-side adapters, duplicated WordPress steps, agent macros and a release-notes card that names 5 banner
languages (there are 13). The jurisdiction rule engine is hidden under Settings → GDPR → Rules by market.

## Goals

1. A site that has never sent data gets a step-by-step guide. A site that sends data gets a compact status view.
2. Three or more install paths: WordPress, AI-built sites (Claude, Lovable, Bolt, v0 …), headless/JS frameworks,
   and other sites / GTM.
3. The legal engine gets its own menu item.
4. **Existing sites keep working.** Same choices give the same snippet, byte for byte. No saved choice is
   rewritten. No change to the tracker, `/v/`, endpoints or the WordPress plugin. Every link to `?tab=setup`
   still works.

## Mode: guide or status

Decided by data, with no new DB state:

- Status view when any signal in `get_measurement_health` has `count_28d > 0` (page views, consent choices,
  aggregate hits, server-side hits, …), or the uptime check has seen the snippet on the home page
  (`snippet_seen_at`), or the site has ever had a page view or an aggregate day (one `limit 1` read each).
- Otherwise: the guide.
- The status view has a "Change installation" button that opens the guide, prefilled. The guide on a site with
  data has a "Back to status" link.
- localStorage `cortiq.setup.<siteId>` keeps the chosen platform and step, as a convenience only. Every read and
  write is wrapped in try/catch; without it the guide starts at step 2 with no platform picked.

## The guide (five steps)

1. **Site.** `AddSiteForm`. Skipped when a site is selected (the dashboard always has one on this tab). "Add another
   site" stays reachable from the status view.
2. **How is the site built?** Four cards:
   - WordPress
   - AI-built (Claude, Lovable, Bolt, v0 …)
   - Headless / JS framework (Next, Nuxt, Astro, Remix …)
   - Other site / Google Tag Manager
3. **Consent.** The existing consent part of `TrackingSnippetSetup`, unchanged: consent setup, tracking mode,
   marketing, banner details, policy checklist and confirmation (writes `policy_confirmations`, aligns
   `sites.tracking_mode` and `sites.consent_setup`). The "I already have a consent banner" option also names a
   homemade banner and points to the contract below; it is still `own-cmp`, no new stored value. For WordPress a
   note maps the choice to the plugin's own settings (Privacy → "Show cookie consent banner", Tracking mode,
   Aggregate measurement), because the plugin does not read the dashboard choice. Next is enabled when the
   snippet gate is open (policy confirmed, banner details valid, or aggregate-only).
4. **Install**, per platform:
   - WordPress: plugin download, Site ID and Tracking ID to paste in Settings → CortIQ. No snippet.
   - AI-built: a copyable prompt for the AI tool (below), then server-side agent measurement by hosting.
   - Headless: the snippet, then server-side agent measurement as the recommended next step.
   - Other: the snippet, with a note that in GTM it goes in a Custom HTML tag on All Pages.
   - The SRI pin option, pin warnings and banner notes stay as they are.
5. **Verify.** Polls measurement health every 15 s and shows each source as it arrives, with a link to Tracking
   Check. On the first data: "Done", then an optional card "Where do you operate? Set market rules →" to
   `?tab=markets`.

Step 3 and step 4 render the same `TrackingSnippetSetup` instance with a `view` prop (`consent` / `install`), so
the choices from step 3 carry into step 4 without lifting state. `view="all"` (the default) is today's component
and stays in use on `/installation`.

## AI-built sites: the contract

None of our own AI-built sites (vikingage, sentrisk.se, cortiq.se, ekonom.biz, expandtalk.se) uses the dashboard
snippet as is; each has a homemade banner and loader. New sites should not: the prompt tells the AI tool to

1. paste the snippet unchanged in the root layout, before `</body>`, on every page (no custom loader, no copy of
   the tracker);
2. if the site has its own banner: on accept or change, write `localStorage.site_cookie_consent` as
   `{"analytics":bool,"marketing":bool,"policyVersion":"<policy version>","expiresAt":"<ISO date, ≤ 12 months>"}`
   and dispatch `new CustomEvent('siteConsentUpdated', { detail: { analytics, marketing } })`. That is what
   `consent-loader.js` and the tracker read (`consentUnexpired` needs `expiresAt`);
3. on withdrawal: remove `cortiq_session_id`, `cortiq_session_expires`, `cortiq_click_ids` and `_ciq_adp` from
   sessionStorage, then reload;
4. if the site has no banner: keep the CortIQ banner the snippet already contains;
5. if the site sends a Content-Security-Policy: add the tracker origin to `script-src` and the API host to
   `connect-src`;
6. list the files it changed.

The prompt is built by `buildAiInstallPrompt()` (pure, tested) from the snippet the page shows, so it carries the
same pinned/unpinned choice. Copying it records `sri_pinned_version` exactly like copying the snippet.

Existing sites are not migrated. The status view shows "Version unknown — custom loader or own copy" as info, with
the same prompt as a way to move to the standard snippet.

## Status view

Replaces `SetupHealthCheck` on this tab.

- **Measurement sources (7 days):** page views, consent choices, aggregate page views, server-side hits; each with
  its 7-day count and last seen.
- **Installed version** from `site_uptime.snippet_version` vs `src/lib/sri-manifest.json`
  (`trackerVersionStatus`): latest → ok; behind → warning; behind a security fix → red. No version → "Version
  unknown": an auto-updating snippet from cortiq.se, a custom loader or an own copy; explained, not an error.
- **Consent:** the site's consent setup and tracking mode, and whether the policy confirmation matches them.
- **Next steps:** server-side agent measurement when no server-side hits; "Where do you operate?" when the legal
  profile is empty; the standard snippet/prompt when the version is unknown or behind.
- **Site settings** (collapsed): Site ID, Tracking ID, delete site. **Add another site** (collapsed): `AddSiteForm`.

## Uptime version detection

`snippetVersion()` in `_shared/uptime.ts` also reads `spa-tracking.js?v=x.y.z` (ekonom.biz's vendored copy). The
regex accepts `ver=` or `v=` after a `cortiq*.js` or `spa-tracking*.js` file. Needs a `site-uptime` deploy.

## Markets & legal rules

New Settings item **Markets & legal rules** (`?tab=markets`): `RulesByMarketTab` and `CoverageByCountryCard`.
The GDPR → "Rules by market" sub-tab stays, as a short card that links to the new tab, so old habits and links
still land somewhere useful.

## Removed from the Setup tab

- The Headless CMS & AEM block (made-up endpoints, Java stub, dead button).
- The "WordPress plugin v…" release-notes card (wrong language count; release notes belong in the plugin).
- The duplicated WordPress steps and tips box inside the install card on this tab (`InstallationGuide` itself is
  unchanged for `/installation`).
- `AgentMacroManager` (it has its own `agent-macros` tab).
- The always-visible "Add website" card (now under "Add another site").

## Architecture

```
src/components/dashboard/setup/
  SetupWizard.tsx        steps 1–5, progress, localStorage convenience
  PlatformStep.tsx       four platform cards
  InstallStep.tsx        per-platform install content around TrackingSnippetSetup view="install"
  VerifyStep.tsx         polling + Done + markets card
  SetupStatus.tsx        status view
src/hooks/useSetupState.ts   guide/status decision (health + ever-reads)
src/lib/setupMode.ts         pure decision + localStorage helpers (tested)
src/lib/aiInstallPrompt.ts   pure prompt builder (tested)
src/components/dashboard/tabs/MarketsTab.tsx
```

`TrackingSnippetSetup` gains `view`, `platform` and `onReadyChange`; with the defaults it renders what it does today.

## Tests

- `tracking-snippet` tests stay green unchanged (snippet builder untouched).
- `setup-onboarding.test.mjs`: mode decision; prompt contains the snippet verbatim, the storage keys the tracker
  uses (read from `public/spa-tracking.js`), the consent contract names `consent-loader.js` reads; Setup tab no
  longer contains the AEM block, release card or `AgentMacroManager`.
- `uptime-snippet-version.test.mjs`: `spa-tracking.js?v=`, and `?v=` on an unrelated file stays null.
- `nav-sections.test.mjs` covers the new `markets` tab automatically.

## Out of scope

- No new DB columns or values; no migration of existing sites; no WordPress plugin change.
- expandtalk-web CSP and vikingage's stale root pages are handled in their own repos.
