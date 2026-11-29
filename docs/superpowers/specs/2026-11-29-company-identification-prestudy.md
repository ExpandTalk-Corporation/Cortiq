# Company identification (IP → company): pre-study

Status: **pre-study, no build decision.** Date: 2026-11-29.
Origin: an external proposal for B2B "Company Intelligence", plus a jurist-agent review in the same session.
Related: PR #205 (IP truncation hardening), `docs/superpowers/plans/2026-11-20-attribution-layer-1-5.md` (reported channel, a
similar consent gate).

## Decisions so far

| Area | Decision |
|---|---|
| Legal basis | **Consent only.** Company identification runs only for visitors who accepted a marketing purpose whose banner text names company identification. No legitimate-interest variant. |
| Truncation | Fixed separately (PR #205): IPv4 /24, IPv6 /48, NULL on unknown formats, triggers on every IP table. |
| Build | On hold. Conversions and funnels come first. |
| Third-party trackers | None on production sites during the pre-study (no vendor pixels or scripts). |
| Existing consent data | `cookie_consents` / `consent_validations` are not reused for traffic analysis. |

## Why consent only

The jurist review assessed three scenarios:

| Scenario | What the customer sees | Basis according to the review |
|---|---|---|
| A | Aggregate visits per company (no person, no journey) | Legitimate interest defensible with conditions: /24 lookup only, unique-visitor threshold, no export, opt-out, DPIA screening |
| B | Company + pages and timeline per visit | Consent + DPIA |
| C | Company + CRM/lead export | Consent + DPIA; CortIQ's role as processor must be checked |

Choosing consent for all three removes most of A's conditions. In particular:

- **Lookup on the full IP before truncation is acceptable** under consent, in memory, and the full IP is never stored. The /24-only
  restriction belonged to the legitimate-interest variant. It also lost accuracy: companies with a /28 or /29 inside an ISP's /24
  would be missed.
- The unique-visitor threshold is no longer a legal condition. It can stay as a product rule (no single-visitor companies
  shown) and is cheap to keep.
- A DPIA is still expected for B and C (systematic monitoring of business visitors, combination with CRM).

Open questions for external counsel before any build (from the external proposal, still valid):

1. Is the company name a personal datum for sole traders and small firms (enskild firma, 1–3 employees)? If so, suppress
   below a company-size threshold or require B/C-level handling.
2. Does a CRM export (C) make CortIQ a joint controller or keep it a processor under art. 28(10)?
3. Which DPA version and sub-processor listing does the IP-to-company vendor need?

The jurist's earlier "CortIQ becomes controller" remark applied only to a retrospective analysis of stored data for CortIQ's
own purposes. It does not apply to the feature itself.

## Consent design

- New purpose text under **marketing** in the CortIQ banner (13 languages) that explicitly names company identification
  ("identifies the company network you visit from").
- Policy version gate, same pattern as `reported_channel_consent_ok` / `sites.reported_channel_policy_version`: only consents
  given under the current policy version count, so consents given before the text existed never count.
- Preferably a **sub-toggle** under marketing, which is safer for granularity than folding the purpose into "marketing".
  Decide with the jurist agent and the banner texts.
- GPC (`Sec-GPC: 1`) stops it, like other sharing purposes (jurisdiction hard floor).
- **External CMPs** (Cookiebot categories, Consent Mode `ad_storage`) have no such purpose. The customer must update their
  CMP text and confirm this in a site setting before the feature turns on. Without the confirmation the feature stays off.
- Full mode only. Cookieless and aggregate mode never do lookups.

## Architecture sketch (if built)

- **Separate hit path**, never inside `aggregate-hit` or `server-hit` (those have no consent and must stay that way).
- Lookup in the Edge Function: full IP in memory → vendor/local dataset → store `company_id` (or label) + truncated IP only.
  The existing `_shared/ip-segments.ts` (`matchIPSegment` → `match_ip_segment`) already follows this "look up before truncation,
  keep the label" pattern for customer-defined CIDR segments. It is not wired anywhere today.
- Filter out ISP, mobile, hosting and education networks before showing anything. ipverse `as-metadata` (CC0) has a
  `category` field (isp / hosting / business / education_research / government_admin) usable as a first filter.
- No company data in Google Ads upload, GA4, AI insights, the public API or MCP until decided per channel.
- Retention follows site retention; the lookup cache is keyed on the network, never the full IP.

## Data inventory (prod, 2026-11-29)

| Table | Rows | With IP |
|---|---:|---:|
| ai_bot_traffic | 31,970 | 21,724 |
| cookie_consents | 4,901 | 224 |
| consent_validations | 630 | 224 |
| tracking_sessions | 15,162 | 0 |
| heatmap_data | 24,630 | 0 |
| form_sessions | 177 | 0 |
| event_debug_log | 0 | 0 |

Human visits keep no IP outside the consent tables, which are excluded from reuse. A retrospective coverage analysis
on stored data is therefore not possible. Only bot traffic would be allowed, and that says nothing about human company
coverage. Coverage has to be measured with the benchmarks below.

## Vendors

| Vendor / dataset | Company names | Licence / price (as found 2026-11) | Notes |
|---|---|---|---|
| IPinfo Lite | No (ASN + AS name/domain) | Free, CC BY-SA, token | No network type. Fine for an ASN-level filter |
| ipverse as-metadata | No | CC0 | `category` per ASN, useful to drop ISP/hosting |
| IPinfo (paid company data) | Yes | Enterprise, from about $1,000/month | |
| Ipregistry | Yes (company field) | Dataset about $500/month | |
| MaxMind GeoIP2 ISP/Enterprise | Organisation | Standard licence covers internal use only | Showing results to customers needs a different licence |
| Snitcher | Yes, B2B focus | About $10k/year | API for resellers to be confirmed |
| Leadfeeder (formerly Dealfront, rebranded 2026-03-24) | Yes, strongest EU coverage | Price not public | Competitor product, not primarily a data vendor |

Prices are list prices found during the pre-study. Confirm them in writing before any calculation.

## Benchmark plan (before any build decision)

1. **Known-network test:** collect 30–50 known company networks (own, customers', public company ASNs) and ask 2–3 vendors for
   evaluation licences or trial API keys. Measure hit rate and correctness for Swedish SMEs vs large companies.
2. **Registry benchmark** (SentriSK side): sample of the companies in SentriSK's company registry + an international sample →
   how many have their own AS/netblock at all? This bounds coverage regardless of vendor.
3. **No production traffic** in the benchmark: no vendor scripts on customer sites and no reuse of stored IPs.

## Economics (rough)

The external proposal estimates about 21 paying customers to carry a $1,000/month licence on data cost alone. CortIQ is
free during beta and has no paying customers today. The licence only makes sense with a pricing tier that carries it, or with a per-lookup vendor
whose price scales with use.

## Priorities

1. Conversions and funnels (`conversion_events` is still empty, see product inventory 2026-11-21).
2. Benchmarks 1–2 above, low cost.
3. Build decision on company identification only after the benchmarks and the counsel questions are answered.
