# Tracking Check — acceptance runs (plan Task 16, 2026-10-13)

Both runs were created directly in the production database for the allowlisted account (same rows as `tracking-check-start` writes) and processed by the deployed worker; Browserless production-ams. Neither site was changed — the tool only visits pages, adds test parameters (`utm_source=cortiq_check`, `gclid=TC_GCLID_TEST`, …) and clicks the cookie banner.

## 1. Customer A — Comparison (spec §2.1)

- 31/31 tasks done, 0 failed.
- Current `https://example.net`, new `https://customer-a-dev.example.workers.dev` (no basic auth).
- Pages `/`, `/pricing/`, `/get-started/`, `/free-trial/`, `/blog/`, `/whitepapers/` and a product page; legacy `/product/`, `/in-depth/`, `/glossary`.
- Headline: "3 problems block go-live · 4 OK · 6 to review".

| Criterion | Result |
|---|---|
| `tags.missing.hubspot` fail with CSP lines in the fix | Met. Fail/high, owner developer; fix lists `script-src` and `connect-src` additions for the HubSpot hosts. The staging site is not fixed yet: it loads HubSpot forms (`js.hsforms.net`) but not the tracking code. |
| `params.survive` pass | Met, all 10 pages including the legacy URLs. |
| `/product/` and `/in-depth/` redirect with parameters kept | Met: single 301, parameters kept. `/glossary` is a 307 → `/glossary/` on the new site (301 on the current) and is reported as `redirects.legacy_quality` warning. |

Other findings (owner in brackets), checked against the raw observations:

- `tags.missing.meta` fail (developer): the current site loads `connect.facebook.net` after accept; the new site never does. Real.
- `consent.before_choice.reddit` fail (cmp): the new site requests `www.redditstatic.com`/`alb.reddit.com` and sets `_rdt_uuid` before any choice. Real.
- `consent.after_reject.cookieless.reddit` warning (legal): Reddit requests after "Reject all" without cookies. Real.
- `csp.blocked.host.ws-assets.zoominfo.com` warning (developer): real CSP violation on the new site.
- `consent.defaults` pass, `forms.present` pass (both HubSpot form GUIDs on both sites), `coverage.consent_automation` pass (CookieYes adapter on both sites).

### Deviation 1 — false "new on the new site" for GTM, GA4 and Reddit (fixed)

`tags.new.gtm`, `tags.new.ga4` and `tags.new.reddit` claimed these load only on the new site. Both sites embed the same container `GTM-TEST123`. The current WordPress site wraps the GTM snippet in `<script type="text/rocketlazyloadscript">` (WP Rocket "Delay JavaScript execution"), which only runs after the first mousemove/keydown/touch. The probe never interacted with the page, so on the current site GTM — and every tag it loads — was invisible in all consent states. A real visitor triggers it within a second.

Fix: `observeState` in `browser-probe.js` moves the mouse after the initial load and after the post-choice reload, then waits for network idle. It never scrolls or clicks, because some banners treat scrolling as consent. Regression test: "observeState moves the mouse after each load so interaction-delayed scripts (WP Rocket) run" in `tracking-check-browser-probe.test.mjs`.

Consequence for this run: the three "new" warnings are wrong, and the comparison may also have missed tags that the current site loads through GTM (they would have been reported as neither missing nor new). The run must be repeated after the worker is redeployed with the fix. HubSpot, Meta and the parameter/redirect results are unaffected — those load outside GTM on the current site.

## 2. Customer B — Policy (spec §2.2)

- 12/12 tasks done, 0 failed.
- `https://customer-b.staging.example-cms.com` (staging, no basic auth), all six commitments, expected IDs `AW-10000000001, G-TEST123456`.
- Pages six pages: start, two product pages, a guide, contact (`/kontakt`) and about (`/om-oss`).
- Headline: "4 commitments are not met · 5 OK · 3 to review · 4 to test manually".

| Criterion | Result |
|---|---|
| No Google requests after "Reject all" | Met for the Google tag on all six pages (no `gtag/js`, `google-analytics.com` or Ads endpoints in `none`/`reject`). Not met literally on `/om-oss`, see deviation 2. |
| `consent.after_reject.cookieless.extellio` warning | Met (warning/medium, owner legal); also `consent.before_choice.cookieless.extellio`. |
| Expected IDs | `tags.expected` pass: both `AW-10000000001` and `G-TEST123456` are installed on staging, so the agency has installed the tags. |

Other findings:

- `consent.category.ga4` fail (cmp): with only Marketing accepted, GA4 sends `g/collect` with `gcs=G110` (ad_storage granted, analytics_storage denied) on every page. Under the agreed basic Consent Mode setup GA4 should not fire without Statistics consent. Real.
- `consent.category.extellio` fail (cmp): Extellio runs with only Marketing accepted (it also runs with no consent at all, see above). Real.
- `consent.defaults`, `params.survive`, `csp.ok`, `coverage.consent_automation` pass (the CMS's consent adapter reached all four states).
- `ads.enhanced_conversions` manual: no `user_data` seen; forms are not submitted, so it must be checked in Google Ads.
- `/kontakt` has no contact form on staging (only language/search forms), so the form checks have little to test here.

### Deviation 2 — Google contact after "Reject all" on `/om-oss` comes from a YouTube embed (documented, not fixed)

`consent.before_choice.google` and `consent.after_reject.google` fail on `/om-oss` only. The request is `https://www.google.com/js/th/….js`, YouTube's player integrity script, loaded by the embedded video (`www.youtube-nocookie.com`, `cdn.plyr.io`, `jnn-pa.googleapis.com`; the same hosts appear in `consent.unknown_after_reject`). It is not the Google tag. The finding is correct as stated — the page does contact Google before consent and after rejection — but the explanation ("Consent Mode basic") and the owner (gtm) point at the wrong cause; the fix is a click-to-load video in the CMS (developer), not a GTM change.

Not fixed in this round: the vendor registry has no YouTube entry, so the check cannot attribute the request. Proposed follow-up: add YouTube (`youtube.com`, `youtube-nocookie.com`, `ytimg.com`, `www.google.com/js/th/`, `jnn-pa.googleapis.com`) as its own vendor so these requests are reported as "YouTube embed loads before consent" with owner developer, separately from the Google tag commitment.

## Open

- Redeploy `tracking-check-worker` with the interaction fix and repeat the Customer A run; record the result here.
- YouTube vendor entry (deviation 2).
