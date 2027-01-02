# Data Processing Agreement (DPA)

**Between:**

- **Data Controller:** The legal entity or individual ("Customer") who has registered an account with CortIQ and embeds the CortIQ tracking script or a CortIQ server-side adapter on their website(s).

- **Data Processor:** Expandtalk Corporation AB, org. nr. 559358-8824, registered office Göteborg, VAT no. SE559358882401, Parmmätaregatan 4B, 417 04 Göteborg, Sweden ("CortIQ").

**Version:** 1.12, dated 2 January 2027.

This Data Processing Agreement ("DPA") governs the processing of personal data by CortIQ on behalf of the Customer, in accordance with Article 28 of the General Data Protection Regulation (EU) 2016/679 ("GDPR"). It forms part of the CortIQ Terms of Service (https://cortiq.se/terms/) and is accepted together with them when the Customer creates an account. Installing the tracking script, plugin, Worker or a server-side adapter with the Customer's keys also confirms acceptance of the version then in force. In case of conflict regarding personal data, this DPA prevails over the Terms of Service.

---

## 1. Subject matter and duration

CortIQ processes personal data on behalf of the Customer for the purpose of providing web analytics services, including visitor behaviour tracking, aggregate measurement where the Customer enables it, server-side measurement of AI crawlers and agents, heatmap generation, conversion analysis and, where the Customer connects its CRM, lead-quality and self-reported source matching of consented conversions, and, where the Customer creates an API key, delivery of results of that processing through CortIQ's API and MCP server (the "Agent API") to the Customer or to a system the Customer chooses.

This DPA enters into force when the Customer accepts the Terms of Service and remains in effect for as long as CortIQ processes personal data on the Customer's behalf.

---

## 2. Nature and purpose of processing

| | |
|--|--|
| **Purpose** | (a) Web analytics — measuring visitor behaviour to improve the Customer's website (after visitor consent); (b) aggregate measurement — daily counts of page views, visits, traffic sources and goals, without storage on the visitor's device (only if the Customer enables it); (c) server-side AI-agent and crawler measurement for the Customer; (d) lead-quality and self-reported source matching of consented conversions against the Customer's CRM, and the self-reported source of a conversion from a form field the Customer configures (optional); (e) delivery of reports and query results on the data in (a)–(d) through dashboards, exports and, where the Customer creates an API key, the Agent API (Section 3.1a) |
| **Nature** | Collection, storage, aggregation, analysis, matching and deletion of visitor data |
| **Categories of data — visitor analytics** | Pseudonymised visitor and session identifiers, page URLs, device type, browser family, country and, for visitors in the United States and Canada, state or province, derived from the IP address of the request (or, if that is unavailable, estimated from the browser's time zone); the same country is recorded with consent records; where the Customer uses another consent tool, the analytics and marketing choice that tool reports, the tool, any Global Privacy Control signal, the session identifier and timestamps (no IP address, user agent or country); interaction events (clicks, scrolls, form activity), in-browser bot-check signals, hashed email addresses and advertising click IDs (marketing consent only); in Full mode and only if the Customer configures it, the self-reported source category (from a fixed list) on a conversion, mapped in the browser from the option the visitor selects in one select or radio field the Customer names – no other field is read for this purpose and free text is never read for it; the sequence of events within one visit (event name, time, page path without query string and up to 1 kB of flat event properties the Customer sends; values that look like email addresses, identifiers or tokens are masked, product and form identifiers only when they look like an email address; click IDs, email addresses, phone numbers and transaction, order, user or visitor IDs are never stored), used for funnel reports. The tracking script does not record sessions |
| **Categories of data — aggregate measurement** | Only if the Customer enables it: IP address and user agent of the request, used only to compute a SHA-256 hash with a random salt that changes every day (the site's report day), and not stored or logged by CortIQ; per hash and day: visit start and last activity, entry path (without query string), referrer domain, UTM source/medium/campaign, device type, goals reached, page-view count, foreground time. Long-term: daily totals per path, source, device and goal, and daily page-view totals per country, where the country is derived from the IP address of the request when it passes through CortIQ's Cloudflare Worker. No cookies, device storage, cross-day identifiers or fingerprinting signals. The script reads the site's stored consent record and Global Privacy Control only to stop on an objection |
| **Categories of data — server-side agent measurement** | For bot-like requests only: IP address truncated to /24 (IPv4) or /48 (IPv6) on the Customer's server before transfer, user agent, URL path, referrer, timestamp. Ordinary human requests are not transferred to CortIQ |
| **Categories of data — CRM lead-quality matching** | Only if the Customer connects HubSpot: the contact's email address sent by the Customer's HubSpot account, which CortIQ hashes with SHA-256 immediately on receipt and does not store or log in plain text, and the lead-status value; if the Customer names a "how did you hear about us" contact property, its value, which CortIQ maps in memory to a self-reported source category (from a fixed list) and does not store or log. The hash, lead status and category are kept only where the hash matches a conversion recorded with marketing consent; otherwise the event is discarded. The self-reported source category is not passed to advertising platforms, Google Analytics or AI services |
| **Categories of data — script delivery** | When a browser loads the tracking script from cortiq.se, CortIQ's web host records a standard access log entry (IP address, user agent, requested file, time) |
| **Categories of data — Agent API output** | Only for a site the Customer has created an API key for; each key is limited to that one site. MCP server: counts and rates per day, page path, traffic source, device type and AI-bot category. REST API: records for that site – sessions (record id, start and last activity, duration, page count, device type, browser, operating system, screen and window size, referrer host name, UTM values), page views (record id, page path, page title, time on page, scroll depth), AI-agent sessions (bot name and type, request and page counts, conversion and exit page), conversion events (event name and value, lead status and value, upload status) and heatmap clicks (page path, position, window size). In both: page paths with query strings and fragments removed and segments that look like identifiers or email addresses masked; referrers as host names only. No IP addresses, visitor identifiers, hashed email addresses, advertising click IDs, field contents or element text are returned. Results are calculated from the visitor data in this section and may relate to identifiable visitors, in particular record-level results and results for sites with few visits |
| **Categories of data subjects** | Visitors to the Customer's website(s), including operators of automated clients (crawlers, AI agents); the Customer's CRM contacts, only where they match a consented conversion |
| **Retention period** | Per-site retention period set in the dashboard (default 365 days, also for sites without GDPR settings). Truncated IPs on AI-bot records are cleared after 30 days; raw Cloudflare log rows are kept at most 90 days. Consent choices reported by another consent tool are deleted 90 days after the latest choice. Web-host access logs follow the web host's log retention. Aggregate measurement: salts and per-day visitor records are deleted once the site's report day has ended (a job runs every 15 minutes); daily totals follow the site's retention period and are deleted when the site is deleted. Further details in the Privacy Policy, section 9. Agent API audit rows (no IP address, arguments or results) are CortIQ's own security records and are kept for 400 days; see the Privacy Policy |

---

## 3. Obligations of the Data Processor (CortIQ)

CortIQ shall:

**3.1** Process personal data only on documented instructions from the Customer — including with regard to transfers of personal data to a third country — unless required to do so by Union or Member State law; in such a case, CortIQ shall inform the Customer of that legal requirement before processing.

**3.1a Agent API.** When the Customer creates an API key in the dashboard and calls the Agent API with it, or lets a system of its choice (for example an AI agent, an automation tool or a script) call it, the Customer instructs CortIQ to make the results described in Section 2 available to whoever presents that key. That instruction covers the recipient and its location, including any transfer to a third country that results from it. The recipient is chosen by the Customer and is not a sub-processor of CortIQ; Section 6.1 does not apply to it. CortIQ does not send Agent API results anywhere on its own initiative and does not choose, contract with or instruct the recipient. The Customer can revoke a key at any time in the dashboard, which ends the instruction for that key.

**3.2** Ensure that persons authorised to process the personal data have committed themselves to confidentiality or are under an appropriate statutory obligation of confidentiality.

**3.3** Implement appropriate technical and organisational measures to ensure a level of security appropriate to the risk, including:
- Encryption of data in transit (HTTPS/TLS) and at rest
- Row-Level Security (RLS) on all database tables ensuring per-Customer data isolation
- IP addresses truncated or not stored, depending on the data type (see the Privacy Policy)
- Access controls limiting staff access to personal data

**3.4** Not engage another processor (sub-processor) without prior written authorisation from the Customer. The Customer gives general written authorisation for the sub-processors listed in Section 6. CortIQ will inform the Customer of any intended changes to sub-processors, giving the Customer the opportunity to object (Section 6).

**3.4a** Impose on each sub-processor, by contract, the same data protection obligations as set out in this DPA, in particular sufficient guarantees to implement appropriate technical and organisational measures so that the processing meets the requirements of the GDPR (Art. 28.4 GDPR). Where a sub-processor fails to fulfil its data protection obligations, CortIQ remains liable to the Customer for the performance of that sub-processor's obligations as for its own acts, subject to Section 9.

**3.5** Assist the Customer, by appropriate technical and organisational measures, in fulfilling the Customer's obligation to respond to requests from data subjects exercising their rights under Chapter III of the GDPR.

**3.6** Assist the Customer in ensuring compliance with Articles 32–36 of the GDPR (security, breach notification, data protection impact assessments, prior consultation).

**3.7** At the Customer's choice, delete or return all personal data upon termination of the service, and delete existing copies unless Union or Member State law requires storage of the personal data. Data deletion upon account closure is completed within 30 days.

**3.8** Make available to the Customer all information necessary to demonstrate compliance with the obligations laid down in Article 28 of the GDPR, and allow for and contribute to audits and inspections conducted by the Customer or a mandated auditor. Audits are primarily carried out through written documentation; on-site audits may take place at most once a year, with at least 30 days' notice, at the Customer's expense, unless a personal data breach or a supervisory authority requires otherwise.

**3.9** Immediately inform the Customer if, in CortIQ's opinion, an instruction infringes the GDPR or other Union or Member State data protection provisions (Art. 28.3, last subparagraph, GDPR). CortIQ may suspend the processing concerned until the Customer has confirmed, amended or withdrawn the instruction.

---

## 4. Obligations of the Data Controller (Customer)

The Customer shall:

**4.1** Ensure a lawful basis exists for each category of personal data processed via CortIQ: consent for visitor analytics and the tracking script's in-browser bot checks, in both Cookieless and Full mode; for server-side agent measurement, the Customer's own legal basis (typically legitimate interest, Art. 6(1)(f) GDPR, supported by a documented balancing test), with the information required by Art. 13 and 21(4) GDPR, including the visitor's right to object. Legitimate interest is not available to public authorities in the performance of their tasks. Server-side agent measurement does not access the visitor's device; in CortIQ's assessment it is not covered by the consent requirement in Art. 5(3) of the ePrivacy Directive, but this is not settled and the Customer makes the final assessment. For aggregate measurement, if the Customer enables it: the Customer's own legal basis (typically legitimate interest, Art. 6(1)(f) GDPR, supported by a documented balancing test), with the information required by Art. 13 and 21(4) GDPR, including how to object. The aggregate script stores nothing on the visitor's device, but it reads the site's stored consent record and instructs the browser to send page-view data; the EDPB (Guidelines 2/2023) treats such transmission as gaining access under Art. 5(3) of the ePrivacy Directive. Whether consent is required under Art. 5(3) and national law (in Sweden, Chapter 9, Section 28 of the Electronic Communications Act (2022:482)) is not settled. The Customer makes that assessment, and CortIQ gives no assurance that consent is not required.

**4.2** Provide data subjects with adequate privacy information, including disclosure of CortIQ as a data processor. CortIQ provides a [Privacy Policy template](./GDPR.md) for this purpose.

**4.3** Configure the CortIQ cookie banner (or an equivalent CMP) to obtain and record valid consent before visitor analytics in Cookieless or Full mode are activated. If the Customer enables aggregate measurement, which does not wait for consent, the Customer ensures that an explicit analytics refusal is recorded in a form the aggregate script reads (the CortIQ banner, Cookiebot, or a Google Consent Mode `analytics_storage` update), or otherwise informs visitors how to object. Where the Customer uses another consent tool, the Customer instructs CortIQ to rely on the choice that tool reports, ensures that the tool reports a grant only after the visitor's active choice and reports withdrawals, and keeps the records needed to demonstrate consent (Art. 7(1) GDPR). CortIQ's copy of the reported choice is not a complete record of consent.

**4.4** Not instruct CortIQ to process personal data in a manner that would violate the GDPR or other applicable data protection law.

**4.5** Respond without undue delay when CortIQ informs the Customer under section 3.9 that an instruction appears to infringe data protection law, by confirming, amending or withdrawing the instruction.

**4.6** For the Agent API (Section 3.1a), the Customer shall: (a) keep its API keys confidential and revoke a key without undue delay if it may have been disclosed to anyone not authorised by the Customer; (b) have a lawful basis and an agreement that meets Article 28 GDPR with any provider that processes Agent API results on the Customer's behalf, for example its AI provider; (c) where the system calling the Agent API, or the provider behind it, is located outside the EU/EEA, ensure that the transfer is covered by a transfer tool under Chapter V GDPR, and tell CortIQ on request which tool applies; (d) not instruct an AI system or other recipient to combine Agent API results with other data in order to identify individual visitors.

---

## 5. Data subject rights

Because CortIQ stores visitor data under hashed identifiers (not names or email addresses), it is not always technically possible to identify a specific individual's data records. Aggregate measurement records cannot be linked to an individual once the site's report day has ended, as the salt is deleted (Art. 11 GDPR). Where technically feasible, CortIQ will assist the Customer in responding to:

- Access requests (Art. 15)
- Rectification requests (Art. 16)
- Erasure requests ("right to be forgotten") (Art. 17)
- Restriction requests (Art. 18)
- Data portability requests (Art. 20)

Requests should be submitted to: [info@expandtalk.se](mailto:info@expandtalk.se)

Agent API results that the Customer or a recipient it chose has already received are outside CortIQ's systems. Erasure or restriction carried out in CortIQ does not reach such copies; the Customer handles them.

---

## 6. Sub-processors

This section is the authoritative list. Other CortIQ pages (for example the security page) refer to it.

### 6.1 Sub-processors

| Sub-processor | Role | Data location | Transfer basis (Section 7) | Agreement |
|---------------|------|---------------|----------------------------|-----------|
| Supabase, Inc. (USA) | Database, authentication and server functions for all processing. Supabase runs the CortIQ project on Amazon Web Services (AWS), which is Supabase's own sub-processor | EU — AWS eu-north-1 (Stockholm) | SCCs, Module 3 | [Supabase DPA](https://supabase.com/legal/dpa) |
| Loopia AB (Sweden) | Web host for cortiq.se, which serves the dashboard and the tracking script file. Its access logs record the IP address and user agent of browsers that load the script | Sweden | No transfer | Loopia's data processing agreement (appendix to its general terms) |
| Plus Five Five, Inc., trading as Resend (USA) | Email delivery of large report exports (over 10,000 rows) — Resend receives the recipient's address and a download link to EU storage that expires after one hour, not the export itself; and, only if the Customer turns them on, site alerts and a weekly report with aggregated site figures, sent to the account owner's address. For these, Resend receives the address and the content of the email | USA | EU-US Data Privacy Framework; SCCs, Module 3 | [Resend DPA](https://resend.com/legal/dpa) |
| Anthropic, PBC (USA) | AI insights on the dashboard overview and the KPI dashboard, and the AI review of bot traffic, using CortIQ's own API key. For the overview, receives aggregated statistics: page paths without query strings, page-view and session counts, device breakdown, form names and conversion rates; for the KPI dashboard, monthly KPI figures and traffic-channel totals; for the bot review, bot names, user agents of the detected bots, countries, page paths and counts. No visitor identifiers or IP addresses. Query strings are removed, and path segments that look like an email address, an ID or a token are masked; a path can still contain personal data if the Customer's site puts it there, for example a name. Anthropic's standard retention is up to 30 days for prompts and outputs, longer where needed to enforce its usage policy or required by law; the default model, Claude Opus 5.6, requires 30-day retention | USA | SCCs, Module 3 | Anthropic's Data Processing Addendum (part of its Commercial Terms) |
| Cloudflare, Inc. (USA) | (1) Geo edge: CortIQ's own Cloudflare Worker, through which the tracking script, the aggregate script and the consent banner send their requests to CortIQ's server functions. Cloudflare receives each request in transit (IP address, user agent and request content), derives the visitor's country – and for the United States and Canada the state or province – from the IP address, and forwards the request with that result to CortIQ's server functions in the EU. CortIQ does not store data in the Worker and has not enabled request logging for it. (2) Edge web analytics and geo lookup for consent-banner gating through CortIQ's own Cloudflare access – only if the Customer enables the Cloudflare integration | Cloudflare's global edge network – normally the data centre nearest the visitor, which may be outside the EEA | SCCs, Module 3; EU-US Data Privacy Framework | [Cloudflare DPA](https://www.cloudflare.com/cloudflare-customer-dpa/), incorporated in Cloudflare's Self-Serve Subscription Agreement |

The installation snippet CortIQ provides requests the tracking script file only after the visitor's analytics consent, and the WordPress plugin serves the file from the Customer's own site, so in the recommended setups no request reaches CortIQ's web host before consent. If the Customer instead loads the file from cortiq.se on every page load, the browser transmits its IP address and user agent to the web host before consent; whether an exception in Chapter 9, Section 28 of the Swedish Electronic Communications Act (2022:482) and Art. 5(3) of the ePrivacy Directive applies to that is not settled, and the Customer makes that assessment. The legal basis for the resulting access log is CortIQ's legitimate interest in operating and securing the service (Art. 6(1)(f) GDPR). The logs are kept for the retention period set by the web host and are not used for analytics.

If the Customer enables aggregate measurement, the aggregate script (inline in the snippet or bundled in the WordPress plugin) does not contact CortIQ's web host, but sends page-view requests through CortIQ's Cloudflare Worker to CortIQ's endpoint at Supabase (EU) without waiting for consent; Section 4.1 applies. If the Worker cannot be reached, the request goes directly to CortIQ's endpoint at Supabase (EU) and no country is recorded for that request.

### 6.2 Services the Customer connects under its own agreement

The following providers are not sub-processors of CortIQ. The Customer connects its own account, key or property, and the provider acts under the Customer's own agreement with it. CortIQ sends or receives data only on the Customer's documented instruction, given by enabling the integration:

| Service | What happens | Whose account |
|---------|--------------|---------------|
| Google Analytics 4 and Google Search Console | CortIQ reads reports from the Customer's property, and can send conversion events to the Customer's GA4 property. The Customer grants CortIQ's service account read access to its own property; Google processes the data under the Customer's own Google terms | The Customer's property, to which the Customer grants access |
| Google Ads | Upload of conversion adjustments (hashed email, click ID, conversion value) for conversions recorded with marketing consent | The Customer's Google Ads account and credentials |
| HubSpot | The Customer's HubSpot account sends lead-status changes to CortIQ (Section 2) | The Customer's HubSpot account and webhook secret |
| Bing Webmaster Tools | CortIQ reads search, indexing and crawl reports for the Customer's site. No visitor data is sent to Microsoft | The Customer's own Bing Webmaster API key |
| Alert channels (Telegram, webhooks) | Security alerts the Customer sets up are sent to the Telegram chat or webhook URL the Customer names. An alert can include the truncated IP address, country, user-agent category and referrer of a suspicious request. The Customer chooses the destination and is responsible for any transfer outside the EU/EEA | The Customer's own Telegram bot or webhook endpoint |
| Anthropic (Claude API), with the Customer's own key | AI assistant and GEO analysis send relevant analytics results to Anthropic. The AI assistant uses Claude Opus 5.6 unless the Customer chooses another model; that model requires 30-day retention of prompts and outputs under the Customer's own Anthropic account. (AI insights with CortIQ's key are listed in Section 6.1.) | The Customer's own Anthropic API key |
| Hosting of server-side adapters (for example Vercel, Netlify, Cloudflare Workers, the Customer's own Node server or WordPress host) | The adapter runs on the Customer's server and sends only bot-like requests to CortIQ | The Customer's own hosting account |
| Agent API (API and MCP server), called by the Customer's own system or agent | The Customer creates an API key limited to one site and its system or AI agent calls CortIQ with it. CortIQ returns the results described in Section 2 to the caller (Section 3.1a). Where the caller passes results to an AI provider, that provider acts under the Customer's own agreement with it | The Customer's API key and the system or provider the Customer chooses |
| Cloudflare, under the Customer's own account (Worker, edge logs) | The CortIQ Cloudflare Worker and any edge logs run in the Customer's Cloudflare account; Cloudflare acts as the Customer's provider. CortIQ receives only the bot-like requests the Worker sends | The Customer's own Cloudflare account |

**6.3 Changes to sub-processors**

CortIQ will notify the Customer at least 30 days in advance before it adds or replaces a sub-processor, or gives a listed sub-processor a new role that involves additional processing of the Customer's personal data. The Customer may object within 14 days of the notification; if no resolution is reached, either party may terminate the service agreement.

---

## 7. International transfers

Analytics data is stored in the EU. The basis for any transfer outside the EEA, per sub-processor:

- **Supabase, Inc.** — data is stored in AWS eu-north-1 (Stockholm). Supabase is a US company, and access to the data by Supabase or its own sub-processors from outside the EEA can be a transfer. Such transfers are covered by the European Commission's Standard Contractual Clauses (Implementing Decision (EU) 2021/914), Module 3 (processor to processor), which are incorporated in the Supabase DPA (Art. 46.2(c) GDPR). Supabase's DPA does not rely on the EU-US Data Privacy Framework.
- **Loopia AB** — processing in Sweden. No transfer.
- **Resend** — data is processed in the USA. Resend participates in the EU-US Data Privacy Framework (adequacy decision (EU) 2023/1795, Art. 45 GDPR). Its DPA also incorporates the SCCs, Module 3, for transfers where CortIQ acts as processor.
- **Anthropic, PBC** — the data listed in Section 6.1 is processed in the USA. Transfers rely on the Standard Contractual Clauses, Module 3, in Anthropic's Data Processing Addendum (Art. 46.2(c) GDPR). No visitor identifiers are sent; a page path can in rare cases contain personal data (Section 6.1).
- **Cloudflare** — requests pass through Cloudflare's edge network, which may process them outside the EEA. For the geo edge, Cloudflare processes the IP address, user agent and request content in transit and returns the country (and US state or Canadian province); nothing is stored in the Worker. With the optional Cloudflare integration, Cloudflare processes visitor IP addresses at its edge to derive country and aggregate traffic statistics. Transfers rely on the Standard Contractual Clauses, Module 3, in Cloudflare's Data Processing Addendum (Art. 46.2(c) GDPR). Cloudflare also participates in the EU-US Data Privacy Framework (Art. 45 GDPR).
- **Customer-connected services (Section 6.2)** — CortIQ transfers data to these providers on the Customer's documented instruction. The transfer basis is governed by the Customer's own agreement with each provider.
- **Agent API** — CortIQ returns results to whatever system presents the Customer's key, on the Customer's instruction (Section 3.1a). If that system or the provider behind it is outside the EU/EEA, the Customer is responsible for the transfer tool under Section 4.6(c). CortIQ does not record where the calling system is located.

On request, CortIQ provides the Customer with a copy of the transfer clauses that apply to a sub-processor.

---

## 8. Security breach notification

In the event of a personal data breach, CortIQ shall notify the Customer without undue delay, and no later than **72 hours** after becoming aware of the breach. Notification will include:

- Nature of the breach and categories of data affected
- Approximate number of data subjects affected
- Likely consequences of the breach
- Measures taken or proposed to address the breach

The Customer is responsible for notifying the relevant supervisory authority (e.g. IMY in Sweden, or the authority in the Customer's Member State) within 72 hours of being notified, where applicable.

If CortIQ detects use of an API key that the Customer has not authorised, or other signs that a key has been compromised, CortIQ informs the Customer without undue delay and may suspend the key. The Customer remains responsible for disclosure of a key it controls.

---

## 9. Limitation of liability

To the maximum extent permitted by applicable law, CortIQ's total liability to the Customer under or in connection with this DPA shall not exceed the greater of:

- (a) the total fees paid by the Customer to CortIQ in the **12 months preceding the event** giving rise to the claim; or
- (b) **EUR 500**.

This limitation does not apply to damage caused intentionally or through gross negligence, or to liability that cannot be limited under applicable law, and does not affect data subjects' rights under Article 82 GDPR. Liability under this DPA and the Terms of Service is subject to one aggregate cap, set out in section 9 of the Terms of Service.

---

## 10. Governing law and jurisdiction

This DPA is governed by the laws of Sweden. Any disputes arising from this DPA shall be subject to the exclusive jurisdiction of the courts of Sweden, without prejudice to the data subject's right to lodge a complaint with a supervisory authority.

---

## 11. Contact

**Data Processor:**
Expandtalk Corporation AB
Parmmätaregatan 4B, 417 04 Göteborg, Sweden
Org. nr. 559358-8824
VAT no. SE559358882401
Email: [info@expandtalk.se](mailto:info@expandtalk.se)
Website: [cortiq.se](https://cortiq.se)

For all GDPR and data protection enquiries: [info@expandtalk.se](mailto:info@expandtalk.se)

---

*Version: 1.12, dated 2 January 2027 (replaces version 1.11 of 24 December 2026). Changes to this DPA follow the change procedure in section 12 of the Terms of Service.*

*Changes in 1.12: consent choices reported by another consent tool (Cookiebot or Google Consent Mode updates) added to the data categories for visitor analytics, with 90-day retention, and the Customer's responsibility for that tool added to 4.3. Same purposes, legal basis, recipients and sub-processors. This is not a material change under section 12 of the Terms of Service: 4.3 already allowed an equivalent consent tool, and processing still requires the visitor's consent.*

*Changes in 1.11: the notice rule for sub-processors now also covers a new role for a listed sub-processor, with the same right to object, and has its own heading (6.3); the daily value and visit records of aggregate measurement follow the site's report day, not the UTC day, and are deleted by a job that runs every 15 minutes (Sections 2 and 5); page paths sent to Anthropic for the bot review are masked, and Sections 6.1 and 7 say that a path can still contain personal data. The new notice rule gives the Customer more than before; the other changes correct descriptions. Correction to the note on 1.10: the AI review of bot traffic existed before version 1.10 but was missing from the list. It runs only when a user clicks Run analysis.*

*Changes in 1.10: Anthropic's retention of prompts and outputs stated in 6.1 and 6.2, as the default model now requires 30-day retention; the AI review of bot traffic, which already existed, added to the Anthropic row, and Section 7 aligned; Resend's role extended to site alerts and a weekly report. No sub-processor is added or replaced, and location and transfer basis are unchanged. This is not a material change under section 12 of the Terms of Service: the emails are off until the Customer turns them on, and no new categories of visitor data are processed.*

*Changes in 1.9: the sequence of events within one visit (event name, page path, limited event properties) added to the data categories for visitor analytics, used for funnel reports. Same purpose (a), same analytics consent, same retention as the events it is built from; visits a site keeps in memory only are stored but left out of funnel reports; the Customer can turn the purpose off. This is not a material change under section 12 of the Terms of Service: event name, page path and time are already processed under purpose (a), and event properties are stored only when the Customer sends them, which is the Customer's own documented instruction.*

*Changes in 1.8: delivery through the Agent API (API and MCP server) added to Section 1 and as purpose (e), with a data category for Agent API output and the retention of Agent API audit rows; new 3.1a (an API key is the Customer's documented instruction, including any resulting transfer; the recipient the Customer chooses is not a sub-processor of CortIQ); new 4.6 (key confidentiality, the Customer's own agreement with its AI provider, transfer tool when the caller is outside the EU/EEA, no re-identification); copies already delivered (Section 5); Agent API row in 6.2 and Section 7; compromised keys (Section 8). This is not a material change under section 12 of the Terms of Service: the Agent API only returns data for a site after the Customer creates an API key for it, which is the Customer's own documented instruction; nothing changes for customers who do not create a key.*

*Clarified 4 December 2026 (editorial, version unchanged): Bing Webmaster Tools and alert channels (Telegram, webhooks) added to the list in Section 6.2. Both already existed, run only when the Customer connects them, and change no processing.*

*Changes in 1.7: self-reported source category (from a fixed list) on a conversion added to the data categories for visitor analytics (form field the Customer configures, Full mode, analytics consent) and CRM matching (HubSpot property, marketing consent); purpose (d) becomes lead-quality and self-reported source matching; the category is not passed to advertising platforms, Google Analytics or AI services. This is not a material change under section 12 of the Terms of Service: the processing is off by default and only starts when the Customer switches it on for a site, which is the Customer's own documented instruction; nothing changes for customers who do not switch it on.*

*Changes in 1.6: Cloudflare's role as sub-processor extended to the geo edge – CortIQ's Cloudflare Worker, through which the tracking script, aggregate script and consent banner reach CortIQ, and which derives country and US/Canadian region from the IP address; country added to the data categories for visitor analytics, consent records and aggregate measurement; transfer basis for Cloudflare stated as SCCs Module 3 first.*

*Changes in 1.5: aggregate measurement (opt-in, off by default) added as a processing purpose and data category, with retention; the Customer's lawful basis and ePrivacy assessment for it added to 4.1 and its objection handling to 4.3; Article 11 note in Section 5; requests to CortIQ's endpoint without consent described in Section 6; stale footer version corrected.*

*Changes in 1.4: server-side agent measurement – Customer's balancing test, Art. 13/21(4) information and the public-authority limit added to 4.1, and the ePrivacy assessment stated as not settled; Cloudflare split into CortIQ's own access (sub-processor) and the Customer's own Cloudflare account (Customer-connected service); script loading clause rewritten: the provided snippet and the WordPress plugin make no request to CortIQ before consent.*

*Changes in 1.3: Anthropic added as a sub-processor for AI insights (replacing OpenAI, which is no longer used); section 3.4a liability aligned with section 9; GA4 access via CortIQ's service account clarified; legal basis for the web host's access logs stated.*

*Changes in 1.2: sub-processor list split into sub-processors and Customer-connected services, with Loopia AB added and AWS shown as Supabase's sub-processor; transfer basis stated per sub-processor; new sections 3.4a (obligations on sub-processors, Art. 28.4 GDPR) and 3.9 (notice of infringing instructions, Art. 28.3 GDPR); section 4.5 amended; CRM lead-quality matching added as a processing category; session recording removed, as the tracking script does not record sessions.*

---

> **For Customers:** You accept this DPA together with the Terms of Service when you create an account. If you require a countersigned copy for your compliance records, contact [info@expandtalk.se](mailto:info@expandtalk.se).
