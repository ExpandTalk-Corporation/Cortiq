# Company identification (IP → company): pre-study

Status: **pre-study.** Company identification is a planned feature (expected in a complete measurement system); this document sets the conditions and the vendor choice. Date: 2026-11-29.
Origin: an external proposal for B2B "Company Intelligence", plus a jurist-agent review in the same session.
Related: PR #205 (IP truncation hardening), `docs/superpowers/plans/2026-11-20-attribution-layer-1-5.md` (reported channel, a
similar consent gate).

## Decisions so far

| Area | Decision |
|---|---|
| Legal basis | **Consent only.** Company identification runs only for visitors who accepted a marketing purpose whose banner text names company identification. No legitimate-interest variant. |
| Truncation | Fixed separately (PR #205): IPv4 /24, IPv6 /48, NULL on unknown formats, triggers on every IP table. |
| Build | Planned. Conversions and funnels come first; the benchmarks below decide vendor and coverage. |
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

## Legal gates

Compliance with the law comes before function and timing. Every gate must pass before any customer can turn the feature
on. A gate that fails stops the feature or changes the design; it is never worked around.

| # | Gate | Basis | Evidence |
|---|---|---|---|
| 1 | Consent is freely given, specific, informed and unambiguous; the purpose names company identification; refusing is as easy as accepting | GDPR art. 4(11), 6(1)(a), 7 | Banner texts (13 languages) reviewed by the jurist agent, then a native-language read |
| 2 | Withdrawal is as easy as giving consent and stops lookups at once; GPC stops it | Art. 7(3), 21(5) | Test: withdrawal → no lookup on the next hit |
| 3 | Proof of consent per hit: policy version gate, no lookup without a current consent | Art. 7(1) | Gate in SQL + test, same pattern as `reported_channel_consent_ok` |
| 4 | Data minimisation: full IP only in memory for the lookup, never stored or logged; only the company label + truncated IP kept | Art. 5(1)(c), 25 | Test like `reported-channel-boundaries`; PR #205 triggers as the floor |
| 5 | Purpose limitation: company data is not used for other purposes or sent to Google Ads, GA4, AI insights, API or MCP without a new decision | Art. 5(1)(b) | Boundary test |
| 6 | DPIA done before launch (systematic monitoring; required at least for scenarios B and C) | Art. 35, IMY's list of processing requiring a DPIA | DPIA document in `docs/legal/` |
| 7 | Transfer to the lookup vendor: no full IP to a third country without a transfer basis (adequacy/DPF certification, or SCCs + transfer assessment); prefer a local dataset so no IP leaves CortIQ | Art. 44–46 | Vendor DPA + sub-processor listing; DPA version bump |
| 8 | Information to visitors: the customer's privacy policy and CortIQ's Privacy/GDPR.md/DPA name the purpose, the vendor and the retention | Art. 13, 28 | Updated texts, DPA version |
| 9 | Roles settled: CortIQ processor, customer controller; CRM export (C) only after counsel answers question 2 | Art. 26, 28 | Counsel answer in writing |
| 10 | Sole traders: company name as a personal datum handled per counsel answer to question 1 | Art. 4(1) | Rule in code + test |
| 11 | Customers with their own CMP must confirm that their consent text covers the purpose; no confirmation, no lookups | Art. 7(1) | Site setting + gate |
| 12 | Records of processing and retention updated | Art. 30, 5(1)(e) | `run_data_retention()` covers the new table |

Copy rule, same as for other features: never "GDPR-compliant", "anonymous" or "no consent needed". Legal text in this spec is a
hypothesis until the jurist review and the counsel answers are in.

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

## Priorities

1. Conversions and funnels (`conversion_events` is still empty, see product inventory 2026-11-21).
2. Benchmarks 1–2 above, low cost.
3. Build once a vendor is chosen from the benchmarks and the counsel questions are answered.
