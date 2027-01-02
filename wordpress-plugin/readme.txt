=== CortIQ Analytics ===
Contributors: cortiq
Tags: analytics, ai-tracking, heatmap, cookie-free, gdpr, chatgpt, ai-bots
Requires at least: 5.6
Tested up to: 6.8
Stable tag: 5.5.30
Requires PHP: 7.4
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Analytics for the agentic web. Track AI agents, human visitors and Core Web Vitals — cookie-free, built for GDPR consent.

== Description ==

CortIQ Analytics gives you a complete picture of who visits your site: human visitors and AI agents alike. AI crawlers and agents are measured server-side by WordPress itself — most of them never run JavaScript, and nothing runs in the visitor's browser. The tracking script (page views, heatmaps, conversions, in-browser agent signals) starts only after the visitor gives analytics consent.

= What you can measure =

**AI agent traffic**
* AI traffic split into training crawlers (GPTBot, ClaudeBot…), agentic fetches (ChatGPT-User, Claude-User, Perplexity-User) and citation crawlers (OAI-SearchBot, PerplexityBot…)
* Which pages AI agents access and how often
* AI referrals — visitors arriving from ChatGPT, Perplexity, Claude, Gemini (after consent)
* AI agent conversion attribution — traffic and goals driven by AI referrals
* Browser type classification: Visual / Headless / Text-based

**Human visitor behaviour**
* Page views, sessions, bounce rate, time on site
* Traffic sources: organic, direct, referral, paid, social
* Click heatmaps — exact click positions per page and device type
* Scroll depth heatmaps — funnel showing how far visitors scroll (25 / 50 / 75 / 100%)
* Form analytics — field-level drop-off analysis
* User journey and navigation flow

**Conversions**
* Goal tracking and conversion funnels
* UTM campaign tracking

**Technical**
* Device, browser and geographic breakdown

= Privacy & GDPR =

The tracking script — in both Cookieless and Full mode, including in-browser bot detection — starts only after the visitor grants Statistics consent via the built-in cookie banner. Cookieless mode additionally avoids fingerprinting and cross-visit profiles. Server-side agent measurement reads only the HTTP request WordPress already receives (user agent, path, truncated IP of bot-like requests), so it involves no consent banner; it is still personal data under GDPR, so mention it in your privacy policy. You decide the legal basis for your site. The banner implements:
* Granular categories (Necessary / Preferences / Statistics / Marketing)
* No pre-ticked boxes for non-essential categories
* Consent ID and timestamp logging
* Google Consent Mode v2 — wired automatically if GA4 is configured
* IP anonymisation enabled by default

All data is stored in the EU.

= Requirements =

* A CortIQ account — [sign up at cortiq.se](https://cortiq.se)
* Site ID from the CortIQ dashboard (Settings → Setup)
* Tracking ID (API key) from the CortIQ dashboard

== Installation ==

1. Upload the `cortiq-analytics` folder to `/wp-content/plugins/`
2. Activate the plugin via the Plugins menu in WordPress
3. Go to **Settings → CortIQ Analytics**
4. Enter your **Site ID** (UUID from CortIQ dashboard → Settings → Setup)
5. Enter your **Tracking ID** (API key from the same page)
6. Optionally enter your **GA4 Measurement ID** (e.g. `G-XXXXXXXXXX`)
7. Save. Tracking starts immediately.

The plugin loads the CortIQ tracking script in `<head>` and shows the cookie consent banner in the footer. Both can be disabled independently.

== Frequently Asked Questions ==

= Do I need a cookie banner? =

Yes, for visitor analytics. CortIQ's page views, heatmaps and sessions start only after Statistics consent, also in Cookieless mode. Without consent only server-side agent measurement runs (on your server, not in the browser). The built-in banner handles this, including Google Consent Mode v2 for GA4.

= Does this work alongside Google Analytics? =

Yes. Enter your GA4 Measurement ID in the plugin settings. CortIQ wires Google Consent Mode v2 automatically — GA4 only fires after the visitor accepts analytics cookies.

= Where is my data stored? =

All data is stored in the EU (AWS eu-north-1 via Supabase).

= Does the plugin slow down my site? =

The tracking script is loaded with `defer` so it does not block rendering.

== Changelog ==

= 5.5.30 =
* Conversions and purchases are measured on sites that use Cookiebot or another consent tool with Google Consent Mode: the visitor's choice is sent along with them.

= 5.5.29 =
* A purchase is sent with a stable order id, so the same order is not counted twice. Set your shop's own id with `data-wfa-order-id`.

= 5.5.28 =
* Each event says whether the visit is kept for the browser tab or only for the current page, so funnel reports can leave out visits that restart on every page load.

= 5.5.27 =
* Consent banners (CortIQ banner and the built-in WordPress banner): when aggregate measurement is on, the banner says that visits are counted in daily totals even without consent, that nothing is stored on the device, and that turning off Statistics stops it (the right to object, all 13 languages). The line is left out when the browser sends Global Privacy Control.
* Install snippet: the CortIQ banner tag gets data-aggregate="true" when aggregate measurement is on.

= 5.5.26 =
* Built-in consent banner, full mode: the statistics text now uses CortIQ's own banner wording, which says what is measured, that browser and device information is used to recognise returning visits, and who processes the data (all 13 languages).
* Built-in consent banner: links to the site's privacy policy when one is set in Settings → Privacy.
* Built-in consent banner: the intro now says the choice can be changed or withdrawn at any time with the 🍪 button at the bottom left (all 13 languages).

= 5.5.25 =
* Paths in "Exclude paths" are now skipped for heatmap clicks and scroll depth, interaction clicks, form analytics, content views and link counts too, not only for page views. Single-page apps that move from a public page into an excluded area no longer send heatmap data from there.

= 5.5.24 =
* The built-in consent banner sends the language it was shown in with each answer (as CortIQ's own banner has done since 5.5.19), so acceptance can be compared per language.

= 5.5.23 =
* A visitor arriving from an AI service (ChatGPT, Perplexity, …) is now reported once, as AI-referred traffic, and no longer also sent to the bot endpoint where it was counted as an unknown bot.

= 5.5.22 =
* Click tracking no longer reads the value of form fields: clicks on inputs, text areas and selects (such as a search box in the menu) are not recorded.

= 5.5.21 =
* Optional self-reported source: a site can name one "how did you hear about us?" select or radio field; with analytics consent the tracker sends only a category mapped from the chosen option. Free-text fields are never read for it. Off unless configured, full mode only.

= 5.5.20 =
* Server-side agent measurement does not send a request that carries Global Privacy Control (Sec-GPC: 1); CortIQ treats it as an objection.

= 5.5.19 =
* The consent banner sends the language it was shown in with each answer, so acceptance can be compared per language.

= 5.5.18 =
* Consent banner wording corrected in Dutch, Finnish, Icelandic, Norwegian and Danish after a legal review of the eight new languages.

= 5.5.17 =
* Consent banner in eight more languages: Dutch, Norwegian, Danish, Finnish, Polish, Italian, Spanish and Icelandic. WordPress locales nb_NO, nn_NO and no get the Norwegian (bokmål) texts.
* Snippet installs with a fixed banner language load a banner file with only that language.

= 5.5.16 =
* Tracking and consent requests go through CortIQ's Cloudflare edge, which adds the visitor's country (and US state / Canadian province). If the edge is unreachable, requests go directly to CortIQ as before.

= 5.5.15 =
* Consent banner: with Global Privacy Control (GPC) on, marketing stays off and the banner says why.
* Consent records now include a country derived from the browser's time zone (approximate); the time zone itself is not stored.

= 5.5.14 =
* Change: A "necessary only" choice is now kept for 180 days before the banner asks again (new setting; an accepted choice is still kept 365 days). The banner never asks again on every visit.
* Change: Withdrawing analytics consent also removes the bot-check page counter from sessionStorage.
* Change: Cookieless mode keeps the session id in sessionStorage after analytics consent, so a visit lasts across page loads in the same tab instead of starting over on every page. Still no cookies, no fingerprinting of human visitors and no cross-visit profile; nothing is stored before consent and the id is removed when consent is withdrawn. The new "Memory only" setting keeps the old behaviour (the session id is not stored, and every page load starts a new visit).

= 5.5.13 =
* Security: The plugin always serves the tracker from your own site. It no longer falls back to loading it from cortiq.se when the bundled copy is missing; tracking then stays off until the plugin is reinstalled.

= 5.5.12 =
* New: GA4-style session timeout. A new session starts after 30 minutes without activity (page views, clicks, scrolls, content interactions or form submits), also within a page left open. The timeout is set per site in the CortIQ dashboard (Settings → GDPR → Configuration, 5–240 minutes) and reaches the tracker with each page view; no plugin setting is needed. Sessions do not split at midnight or on a campaign change. In cookieless mode the expiry is kept in memory only.

= 5.5.11 =
* Fix: Visitor profiles now record an estimated country from the browser time zone (no IP lookup), the same estimate page views already use.

= 5.5.10 =
* Fix: AI referral detection no longer counts visits with utm_source "mail" or "email" (or sites such as bayou.com) as AI assistant traffic. Microsoft Copilot, You.com and Phind referrals count the same in the tracker and the dashboard AI segment.

= 5.5.9 =
* New: Aggregate measurement reports engagement with the GA4 definitions — engaged visits (10 seconds in the foreground, 2+ page views or a conversion), engagement rate, engaged visits per visitor and average engagement time.
* Fix: Bursts of crawler hits (several new direct visitors on one page within seconds) are no longer counted as visitors; the dashboard shows how many hits were filtered.

= 5.5.8 =
* Fix: ordinary Safari and iPhone visitors are no longer reported as AI bots.

= 5.5.7 =
* New: optional Aggregate measurement — counts page views, sources and form goals without consent (no cookies, no device storage, no identifiers).

= 5.5.6 =
* Conversion goals from the CortIQ dashboard (form submits, clicks) are now recorded.
* Content performance: elements marked data-cortiq-content are counted (impressions and clicks, aggregate only).

= 5.5.5 =
* The `excludePaths` setting now also skips page views (including single-page-app route changes), not only bot detection.

= 5.5.4 =
* Submissions of embedded SentriSK forms (iframe from sentrisk.se) are now recorded as form conversions.
* Page views now include the browser time zone, used to estimate the visitor's country for the Locations report (no IP lookup).

= 5.5.3 =
* The tracking script is now served from your own site (bundled in the plugin) instead of cortiq.se, so loading a page sends nothing to CortIQ before the visitor has consented.

= 5.5.2 =
* Tracking script: canvas and WebGL fingerprinting removed entirely (it was opt-in via `fingerprintConsent` and required marketing consent). The `fingerprintConsent` option is now ignored.

= 5.5.1 =
* Tracking script: a stored consent whose `expiresAt` is a number (epoch milliseconds, as some custom banners write it) is now honoured, not silently treated as expired.

= 5.5.0 =
* New: server-side AI agent measurement. WordPress reports bot/agent requests, robots.txt / llms.txt fetches and hits on a hidden honeypot link to CortIQ (IP truncated, human requests never sent). Adds `Disallow: /cortiq-trap/` to the virtual robots.txt. On by default when a Tracking ID is set; toggle in Settings → CortIQ.
* Tracking script: in-browser bot detection (bot probe, canary, honeypot) now waits for analytics consent like everything else in the script. The script also accepts `data-site-id` / `data-api-key` on its own tag, and no longer logs visitor profiles to the console.

= 5.4.3 =
* Tracking script: reads Google Consent Mode v2 from the dataLayer when no CortIQ banner or Cookiebot choice exists, so CMPs wired to Google Tag Manager (OneTrust, Usercentrics, CookieYes and others) work without extra code. Click and scroll heatmap points are stored again.

= 5.4.2 =
* Fix: cookieless sites no longer log a visitor-identification error (the server skips profiling by design).

= 5.4.1 =
* Tracking script: AI-referral measurement (visitors arriving from ChatGPT, Perplexity, Claude, Gemini) now starts only after analytics consent. Only AI-bot and security detection runs without consent.

= 5.4.0 =
* Plugin and tracking script now share one version number; `spa-tracking.js` exposes it as `window.CortIQ.version`.
* Fix: consent choices now include `expiresAt`, which the current tracking script requires. Before this, a saved choice was ignored on the next page load and analytics stopped after the first page. Existing choices are upgraded automatically — visitors are not re-prompted. The tracking script also accepts choices saved by 5.3.x, so sites that have not updated yet keep working.
* The Statistics toggle is always shown: Cookieless mode now requires analytics consent too. Settings and readme text updated to match.

= 5.3.5 =
* Cache-bust: bumped version so browsers re-fetch the latest `spa-tracking.js` from the CDN. Ensures the updated consent behaviour (clicks, scroll, heatmaps and conversion capture now require analytics consent even in cookieless mode; aggregate page-view measurement stays banner-free) reaches installed sites. No settings change required.

= 5.3.4 =
* Optional geo-gating: show the cookie banner only to EEA / UK / Switzerland visitors (Privacy settings). Visitors elsewhere don't see it; cookie-free tracking still runs.

= 5.3.3 =
* GA4 Consent Mode v2 hardened: all six signals (adds functionality/personalization/security_storage), region-scoped defaults (EEA+UK+CH — visitors elsewhere aren't gated), ads_data_redaction + url_passthrough.
* New settings: geo scope for consent defaults, policy version (change to re-prompt everyone), and re-ask cooldown (days).

= 5.3.2 =
* Reopen control: for visitors on necessary-only it becomes a small labelled "Cookies" pill — a discreet, static invitation to reconsider (no animation, no notification dots). Full-consent visitors keep the plain icon.

= 5.3.1 =
* Banner: close (X) button. Dismissing saves "necessary only" — closing never implies consent (EDPB).
* Two more banner languages: Français and Português (now English, Svenska, Deutsch, Français, Português).

= 5.3.0 =
* Cookieless mode without the Statistics toggle in the banner. Superseded in 5.4.0: Cookieless mode now waits for consent too. Choose Cookieless or Full per site under Tracking mode.
* Banner localisation: English, Svenska and Deutsch, auto-detected from the WordPress locale (or set it manually), with clearer value-based copy.
* GA4 Consent Mode v2: Basic (GA4 loads only after the visitor accepts Statistics — default) or Advanced (cookieless pings + modelling).
* Banner: a saved choice (including reject) is respected for ~12 months — no re-prompting (since 5.5.14: necessary-only for 180 days by default). The reopen icon reflects the current consent level.

= 5.2.3 =
* Cookie banner: configurable accent colour — pick a preset, use the colour picker, or enter a custom hex value
* Smaller, subtler "reopen cookie settings" button; banner is slightly narrower
* Settings → CortIQ Analytics → "Banner color"

= 5.2.2 =
* Cookie banner button order: Accept all / Only necessary / Save selection

= 5.2.1 =
* Fix: page views, heatmaps and sessions now fire reliably (tracking script configuration)

= 5.2.0 =
* GDPR: consent decisions are recorded server-side as compliance proof (Art. 7), not just in the browser
* Cookie banner posts to the CortIQ consent ledger with policy-version tracking
* Enter the Site ID and Tracking ID exactly as shown in the CortIQ dashboard — both now work directly

= 5.1.0 =
* Unified single-file plugin — no class dependencies
* Full rebranding to CortIQ Analytics
* Improved settings page with live status indicators
* Legacy GA measurement ID migration (from pre-5.1 installs)

= 5.0.0 =
* AI agent detection: ChatGPT Browser, Perplexity Comet, Claude Browser
* Cookie-free server-side analytics
* GA4 server-side integration
* Agent-specific dashboards

= 4.2.0 =
* Google Site Kit integration
* Navigation sync

= 3.0.0 =
* Supabase backend integration
* Improved tracking with retry logic
