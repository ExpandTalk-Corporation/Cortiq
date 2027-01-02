import type { ContentPageData } from './types';

// CortIQ's own privacy policy (GDPR art. 13/14). The Swedish version in privacy-sv.ts must say the same
// thing: change both in the same commit. Wording in sections 6.1–6.5 went through jurist review
// (2026-10-30, 2026-11-20, 2026-11-21); tests/foundation pins the parts that must not drift.
export const PRIVACY_UPDATED = '2 January 2027';

export const PRIVACY: ContentPageData = {
  path: '/privacy/',
  breadcrumb: [{ label: 'Privacy policy', path: '/privacy/' }],
  cta: false,
  eyebrow: 'Privacy',
  status: `Last updated ${PRIVACY_UPDATED}`,
  h1: 'Privacy policy',
  lead: "How Expandtalk Corporation AB handles personal data in CortIQ: on cortiq.se, in your CortIQ account and on the websites that use CortIQ. [Läs på svenska](/privacy/sv/).",
  sections: [
    {
      id: 'summary',
      heading: '1. Summary',
      blocks: [
        {
          type: 'list',
          items: [
            '**Two roles.** For cortiq.se and CortIQ accounts we are the controller. For data collected on our customers\' websites we are a processor, and the website owner is the controller (section 2).',
            '**Visitor analytics needs consent.** On customer websites and on cortiq.se, the CortIQ tracking script waits for analytics consent. Advertising features also need marketing consent (sections 6.4 and 6.5).',
            '**Some measurement stores nothing on your device.** Server-side bot measurement, server logs and, if the website owner turns it on, aggregate page counts do not store anything on your device (sections 6.1–6.3).',
            '**Stored in the EU.** Our database runs on AWS in Stockholm. Some providers are US companies; section 10 lists the transfer basis for each.',
            '**We do not sell personal data, we build no advertising profiles and we make no automated decisions** with legal or similarly significant effects (sections 8 and 14).',
          ],
        },
      ],
    },
    {
      id: 'who-we-are',
      heading: '2. Who we are and our role',
      blocks: [
        { type: 'p', text: 'CortIQ is provided by **Expandtalk Corporation AB**, company registration number 559358-8824, VAT number SE559358882401, Parmmätaregatan 4B, 417 04 Göteborg, Sweden. Email: info@expandtalk.se.' },
        {
          type: 'table',
          head: ['You are', 'Our role', 'Where to send questions'],
          rows: [
            ['A visitor to cortiq.se', 'Controller', 'info@expandtalk.se'],
            ['A CortIQ account holder, including use of the API, the MCP server and Tracking Check', 'Controller', 'info@expandtalk.se'],
            ['Someone who emails us or sends the enterprise contact form', 'Controller', 'info@expandtalk.se'],
            ['A visitor to a website that uses CortIQ', 'Processor for the website owner, under our [Data Processing Agreement](/dpa/)', 'The owner of that website. If you contact us instead, we forward your request to the website owner and help them respond.'],
          ],
        },
        { type: 'p', text: 'We have assessed that we are not currently required to appoint a data protection officer (art. 37 GDPR), and we review this as the service grows. Send privacy questions to info@expandtalk.se.' },
      ],
    },
    {
      id: 'cortiq-se',
      heading: '3. Visitors to cortiq.se',
      blocks: [
        { type: 'p', text: 'cortiq.se loads no Google Analytics, advertising pixels or other third-party tracking scripts. Fonts are served from cortiq.se itself.' },
        {
          type: 'table',
          head: ['What', 'Data', 'Purpose', 'Legal basis', 'Retention'],
          rows: [
            ['Delivering the website', 'IP address, User-Agent, requested file and time, in our web host\'s access log', 'Deliver pages and files, keep the site secure', 'Legitimate interest (GDPR art. 6(1)(f)) in running and securing the website', 'Our web host\'s log retention (section 11)'],
            ['Your consent choice', 'The choice itself, in your browser (section 15). When you choose, a consent record: the choice, a session identifier, the IP address with the host part removed, User-Agent, time, policy version, banner language and country', 'Remember your choice and be able to show it', 'Legitimate interest (art. 6(1)(f)) in being able to demonstrate consent (art. 7(1))', 'In your browser: 12 months after accepting, 6 months after choosing necessary only. Consent records: 2 years'],
            ['Statistics, only after you accept statistics in our banner', 'The CortIQ tracking script in cookieless mode: pages viewed, referrer, clicks, scroll depth, form interactions (not field content), device type, browser, country and a session identifier in sessionStorage. The dashboard, login and Tracking Check pages are not measured.', 'Understand how cortiq.se is used and improve it', 'Consent (art. 6(1)(a))', 'The retention period set for cortiq.se in CortIQ (365 days)'],
          ],
        },
        { type: 'p', text: 'You can change your choice at any time with the "Cookie settings" button on the page. Withdrawing consent stops the statistics and clears the session identifier. It does not affect processing before the withdrawal.' },
      ],
    },
    {
      id: 'account',
      heading: '4. CortIQ account holders',
      blocks: [
        {
          type: 'table',
          head: ['What', 'Data', 'Purpose', 'Legal basis', 'Retention'],
          rows: [
            ['Account', 'Email address, password (stored only as a hash by our provider Supabase), name if you give one, the version of the terms you accepted and when', 'Create and run your account, log you in, contact you about the service', 'Contract (art. 6(1)(b)), or legitimate interest (art. 6(1)(f)) when you act for a company', 'While the account exists; deleted within 30 days after you close it, unless the law requires us to keep it longer'],
            ['Sites, settings and integrations', 'Website addresses, settings, goals, alerts, saved reports, AI insight runs, and access tokens for services you connect', 'Provide the features you use', 'Contract (art. 6(1)(b))', 'Until you delete the item or the site; deleting a site deletes all of its data immediately'],
            ['Service emails', 'Your email address; for large report exports a download link that expires after one hour', 'Send exports, alerts and notices about the service', 'Contract (art. 6(1)(b))', 'Not stored beyond the delivery log at our email provider'],
            ['API and MCP requests', 'API key, endpoint, method, status code, response time and User-Agent. The IP address is not stored.', 'Secure the service and enforce rate limits', 'Legitimate interest (art. 6(1)(f))', 'User-Agent (and IP addresses logged before 8 December 2026) cleared after 90 days; the rest is deleted with the API key'],
            ['MCP tool calls', 'API key, site, tool, permission, outcome (for example denied or rate limited), cost units, duration, number of rows and bytes returned, and time. Not the query results.', 'Audit agent access, enforce permissions and limits, show you recent calls', 'Legitimate interest (art. 6(1)(f))', '400 days. Deleting the API key removes the link to the key, not the log row; deleting the site deletes its rows'],
            ['Tracking Check', 'The addresses you check (page paths without query strings), policy settings, results, schedules and share links. Quotas are counted per account, not per IP address.', 'Run the checks you ask for and show the results', 'Contract (art. 6(1)(b))', 'Detailed observations 90 days; runs, findings and schedules until you delete them or the account. Share links expire after at most 90 days.'],
          ],
        },
        { type: 'p', text: '**Required data.** An email address, a password and acceptance of the terms are needed to create an account; without them we cannot provide one. Your name is optional.' },
        { type: 'p', text: '**Payment.** CortIQ is free during the beta, and we collect no payment details. We will update this policy before paid plans start.' },
        { type: 'p', text: 'We use this data to provide the service. We do not use it for advertising and do not sell it.' },
      ],
    },
    {
      id: 'contact',
      heading: '5. When you contact us',
      blocks: [
        {
          type: 'table',
          head: ['What', 'Data', 'Purpose', 'Legal basis', 'Retention'],
          rows: [
            ['Email to us', 'Your name, email address and what you write', 'Answer you and handle your matter', 'Legitimate interest (art. 6(1)(f)) in answering; contract (art. 6(1)(b)) when it concerns your account', 'Up to 2 years after the matter is closed'],
            ['Enterprise contact form on the pricing page', 'Name, email address, company, phone number and message', 'Answer your request and discuss an agreement', 'Legitimate interest (art. 6(1)(f)) in answering business enquiries', '12 months after your last contact with us'],
            ['Requests to exercise your rights', 'Your contact details, the request and how it was handled', 'Handle the request and show that we did', 'Legal obligation (art. 6(1)(c), arts. 12–22) to handle the request; legitimate interest (art. 6(1)(f)) in being able to show how we handled it', '1 year after the request is completed, and at the latest 3 years after it was made'],
          ],
        },
        { type: 'p', text: 'We send no newsletters or marketing emails.' },
      ],
    },
    {
      id: 'customer-sites',
      heading: '6. Visitors to websites that use CortIQ',
      blocks: [
        { type: 'p', text: 'The owner of the website decides whether and how CortIQ is used there, and is the controller. We process the data on their behalf, under our Data Processing Agreement. The website owner decides the legal basis and must inform you; this section describes what CortIQ can do, so you can see it in one place. To exercise your rights, contact the website owner.' },
        {
          type: 'table',
          head: ['Processing', 'When it runs', 'Stored on your device', 'Typical legal basis (decided by the website owner)'],
          rows: [
            ['6.1 Server-side AI-agent and bot measurement', 'Always, if the website owner installs a server adapter', 'Nothing', 'Legitimate interest (art. 6(1)(f))'],
            ['6.2 Server and edge logs', 'If the website owner connects its logs or Cloudflare', 'Nothing', 'Legitimate interest (art. 6(1)(f))'],
            ['6.3 Aggregate measurement', 'Only if the website owner turns it on; stops on a refusal or Global Privacy Control', 'Nothing', 'Legitimate interest (art. 6(1)(f)); the ePrivacy question is open'],
            ['6.4 Visitor analytics', 'Only after analytics consent', 'A session identifier in sessionStorage', 'Consent (art. 6(1)(a))'],
            ['6.5 Marketing and advertising measurement', 'Only after marketing consent, full mode only', 'Ad click IDs in sessionStorage', 'Consent (art. 6(1)(a))'],
          ],
        },
      ],
    },
    {
      id: 'server-side',
      heading: '6.1 Server-side AI-agent and bot measurement (nothing stored on your device)',
      blocks: [
        { type: 'p', text: 'AI crawlers and agents are measured on the website owner\'s own server or edge (for example a Next.js, Netlify or Cloudflare function, Node middleware or the WordPress plugin), from the HTTP request the server already receives:' },
        {
          type: 'list',
          items: [
            'Requests whose User-Agent matches a known crawler or bot, classified as training, agentic or citation traffic',
            'Fetches of robots.txt and llms.txt',
            'Requests to a hidden honeypot link in the server-rendered HTML, which is not visible to human visitors and is normally followed only by automated clients',
            'Ordinary human requests are filtered out on the website owner\'s server and never sent to CortIQ',
          ],
        },
        {
          type: 'list',
          items: [
            'Data per request: timestamp, URL path, referrer, User-Agent and the IP address truncated to /24 (IPv4) or /48 (IPv6) on the website owner\'s server before it is sent. The truncated IP is cleared after 30 days.',
            'Nothing is stored on or read from the visitor\'s device.',
            'Used for crawler and AI-agent measurement and site protection — not for advertising or visitor profiling.',
            'A request with the Global Privacy Control signal (`Sec-GPC: 1`) is treated as an objection and not sent to CortIQ.',
            'The CortIQ script\'s in-browser bot checks (bot probe, honeypot, canary) are different: they read device properties, so they run only after analytics consent (section 6.4).',
          ],
        },
        { type: 'p', text: '**Legal basis:** the website owner, as controller, decides the legal basis; typically this is legitimate interest (GDPR art. 6(1)(f)) in understanding, managing and protecting against automated traffic. Because the measurement only uses the HTTP request and does not store or read information on the visitor\'s device, our assessment is that it is not covered by the consent requirement in ePrivacy Directive art. 5(3) (chapter 9, section 28 of the Swedish Electronic Communications Act, 2022:482). The request data is still personal data under the GDPR, and you may object to the processing (art. 21 GDPR). This is our interpretation; supervisory authorities may take a different view.' },
      ],
    },
    {
      id: 'server-logs',
      heading: '6.2 Server and edge logs (without consent)',
      blocks: [
        { type: 'p', text: 'Every HTTP request produces a log entry on the web server, and — where the website owner enables the Cloudflare integration — at Cloudflare\'s edge. CortIQ processes these logs for technical operation, security and bot classification. For requests classified as automated (crawlers, AI bots, scrapers, monitoring) CortIQ stores:' },
        {
          type: 'list',
          items: [
            'Timestamp of the request',
            'HTTP method and URL path without query string (e.g. GET /products/product-123)',
            'HTTP status code (200, 404, 500)',
            'User-Agent (used for crawler and bot classification)',
            'Referrer',
            'Country, derived from the IP address',
            'Truncated IP address — truncated to /24 (IPv4) or /48 (IPv6) before CortIQ stores it; the full IP address is not stored',
            'Request identifier (e.g. Cloudflare Ray ID) and load time',
          ],
        },
        { type: 'p', text: 'For requests that look human or cannot be classified, CortIQ keeps only an anonymous count: timestamp, method, status code, country and whether it was a file request. No User-Agent, referrer, IP subnet, request identifier or URL is stored for those requests.' },
        { type: 'p', text: 'Log processing sets nothing on the visitor\'s device. Log data is used to operate the service, detect errors and attacks, and classify crawlers and AI bots (which typically do not execute JavaScript and are only visible in logs). It is not used to build visitor profiles and is not shared with advertising recipients.' },
        { type: 'p', text: '**Legal basis (our assessment):** legitimate interest (GDPR art. 6(1)(f)) in operating and securing the service. Server logging does not involve storing or reading information on the visitor\'s device.' },
      ],
    },
    {
      id: 'aggregate',
      heading: '6.3 Aggregate measurement (optional, set by the website owner)',
      blocks: [
        { type: 'p', text: 'A website owner can turn on aggregate measurement for its site. It is off by default. When it is on, a small script on the site counts page views without waiting for a consent choice. It writes nothing to your device (no cookies, localStorage or sessionStorage), sets no identifier and reads no device-fingerprinting signals.' },
        { type: 'p', text: '**What is sent to CortIQ:** for each page view, the page address without query string, the referring page, UTM campaign values (source, medium, campaign) and the time the page was in the foreground. When you submit a form that the website owner has set up as a goal, the goal is sent too. As with any web request, your browser also transmits your IP address and browser User-Agent.' },
        {
          type: 'list',
          items: [
            'Your IP address and User-Agent are combined with a random value that changes every day into a one-way hash. CortIQ does not store or log the IP address or User-Agent. Only the device type (desktop, mobile or tablet) is kept.',
            'The referrer is reduced to its domain. Requests from known bots and automated browsers are discarded.',
            'Parts of the page address, UTM values and form names that look like an email address, a long number or an ID are replaced (for example `/order/:id`) or dropped before anything is counted.',
            'For the current day, the hash is used to count visits (a new visit starts after 30 minutes of inactivity or when you arrive from a new referrer or campaign): entry page, referrer domain, UTM values, device type, goals reached, number of page views and time in the foreground.',
            'Once the day has ended, in the website\'s report time zone, the daily value and these visit records are deleted, normally within an hour. After that, the hash cannot be recomputed or linked across days.',
            'Only daily totals are kept: page views per page and per country, and visits, visitors, engagement and conversions per traffic source and device type. The country is derived from the IP address when the request passes through CortIQ\'s Cloudflare Worker (section 9); otherwise no country is recorded.',
          ],
        },
        { type: 'p', text: '**What is not done:** no cookies or other storage on your device, no identifier across days, no visitor profile, no clicks, scroll depth, heatmaps, session replay or advertising click IDs.' },
        { type: 'p', text: '**Reading your consent choice:** the script reads the consent choice stored by the site\'s consent tool, but only to detect a refusal. It recognises the CortIQ consent banner, Cookiebot and Google Consent Mode (`analytics_storage` updated to denied). It also reads your browser\'s Global Privacy Control setting. A Consent Mode default of denied, which sites set before you have made a choice, is not treated as a refusal. Some consent tools repeat an earlier refusal only as such a default; the script does not detect that refusal unless the tool also reports it as an update.' },
        { type: 'p', text: '**Legal basis:** the website owner, as controller, decides whether to use aggregate measurement and on what legal basis; typically this is legitimate interest (GDPR art. 6(1)(f)) in knowing how its website is used. Legitimate interest is not available to public authorities in the performance of their tasks. Whether the consent requirement in ePrivacy Directive art. 5(3) (chapter 9, section 28 of the Swedish Electronic Communications Act) applies is not settled. The script stores nothing on your device, but it reads the stored consent choice and instructs your browser to send the data above. The European Data Protection Board (EDPB) treats such script-triggered sending as access to the device (Guidelines 2/2023). The website owner makes this assessment.' },
        { type: 'p', text: '**Your right to object (art. 21 GDPR):** refuse analytics (Statistics) in the site\'s consent tool, or turn on Global Privacy Control in your browser. Nothing more is then sent. Data already sent stays in that day\'s count and in the daily totals. If the site uses a consent tool other than those listed above, use Global Privacy Control or contact the website owner.' },
      ],
    },
    {
      id: 'visitor-analytics',
      heading: '6.4 Visitor analytics (requires analytics consent)',
      blocks: [
        { type: 'p', text: 'Visitor analytics in cookieless and full mode starts **only after you grant analytics (Statistics) consent**. It covers:' },
        {
          type: 'list',
          items: [
            'Page views and most visited pages',
            'AI referrals — when a visit arrives from an AI service such as ChatGPT or Perplexity (referring site, landing page with UTM parameters only, device type, time on page)',
            'Referrers and traffic sources (including UTM parameters)',
            'Sessions, device type, browser and country (for the United States and Canada also state or province), derived from the IP address or, if that is unavailable, estimated from the browser time zone',
            'Clicks and link clicks',
            'Scroll depth and heatmaps',
            'Form interactions and form submissions. Field content is not captured, with one exception in Full mode, only if the site operator sets it up: when a form asks how you heard about the site, the option you select in that one list or choice field is stored as a source category from a fixed list (for example “search engine” or “podcast”). No other field is read for this, and free text is never read for it. (Hashing of an email address with marketing consent is described in section 6.5.)',
            'E-commerce events and conversions (full mode)',
            'Funnel steps: the order of events within one visit (for example product page, cart, checkout), so the site can see how many visits reach each step. Stored: event name, time, page address without query string and limited event details the site sends (for example product or plan); values that look like email addresses or identifiers are masked. Reports count visits, not people.',
            'In-browser bot checks — bot probe (device capability signals, sent only for clients that look automated), honeypot and canary links',
          ],
        },
        {
          type: 'table',
          head: ['', 'Cookieless mode', 'Full mode'],
          rows: [
            ['Cookies', 'None', 'None'],
            ['Session identifier', 'In sessionStorage, deleted when the tab closes; only in memory if the website owner chooses that', 'In sessionStorage, deleted when the tab closes'],
            ['Recognising the same browser across visits', 'No', 'Yes, on that website only (section 8)'],
            ['Conversions', 'No', 'Yes'],
            ['Advertising click IDs', 'No', 'Only with marketing consent (section 6.5)'],
          ],
        },
        { type: 'p', text: '**Legal basis:** consent (GDPR art. 6(1)(a); ePrivacy Directive art. 5(3)).' },
        { type: 'p', text: '**Consent given in another consent tool:** if the website uses another consent tool (Cookiebot, or a tool that sends Google Consent Mode updates), CortIQ stores the choice that tool reports for your visit: analytics and marketing yes or no, the tool, any Global Privacy Control signal, the session identifier and the time. A refusal is stored only if a visit is already being measured, so that processing stops. No IP address, User-Agent or country is stored with it. The website owner is responsible for the consent itself and for being able to demonstrate it.' },
        { type: 'p', text: '**Withdrawal:** you can withdraw consent at any time via the site\'s cookie settings. Tracking stops immediately, and the session identifier and any stored click IDs are cleared from your browser. In full mode, withdrawal stops new data being linked to your visitor profile (section 8); data already collected is kept until the retention period ends or you ask the website owner to erase it. Withdrawal does not affect the lawfulness of processing carried out before it.' },
      ],
    },
    {
      id: 'marketing',
      heading: '6.5 Marketing and advertising measurement (requires marketing consent)',
      blocks: [
        { type: 'p', text: 'In full mode, and only if you grant **marketing** consent, CortIQ may also process:' },
        {
          type: 'list',
          items: [
            'Advertising click IDs from the page URL (`gclid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`), kept in sessionStorage for the tab session and linked to conversions.',
            'Conversion feedback to advertising platforms (e.g. Google Ads Enhanced Conversions), using a SHA-256 hash of an email address submitted in a form together with the click ID (section 9). The tracking script hashes the email in the browser; the plain email is not sent to CortIQ.',
            'Linking your answer to “how did you hear about us?” — if the site operator connects HubSpot and asks this question there, the email hash is used to link your answer to your conversion. Only a source category from a fixed list is stored; the answer as written is not stored, and the category is not sent to advertising platforms or AI services.',
          ],
        },
        { type: 'p', text: 'None of the above runs in cookieless mode or without marketing consent. When your browser sends Global Privacy Control, the CortIQ script treats it as a refusal of marketing processing. A SHA-256 hash of an email address is still personal data (pseudonymised) under the GDPR.' },
        { type: 'p', text: '**Legal basis:** consent (GDPR art. 6(1)(a); ePrivacy Directive art. 5(3)).' },
      ],
    },
    {
      id: 'public-tools',
      heading: '7. Public tools',
      blocks: [
        { type: 'p', text: '**GTM container audit.** The GTM container audit at [/gtm-audit/](/gtm-audit/) runs in the visitor\'s browser; the uploaded file is not sent to CortIQ. After each audit the page sends anonymous totals — the number of tags in a range, counts per tag type, known vendor, finding and migration class, and the audit engine version — which CortIQ adds to daily counters. No tag names, container IDs, domains, URLs, IP addresses or User-Agents are stored in the counters, and nothing is stored on the visitor\'s device.' },
        { type: 'p', text: 'The cookie consent checker and the website migration check are Tracking Check, which needs an account (section 4).' },
      ],
    },
    {
      id: 'profiling',
      heading: '8. Profiling and automated decisions',
      blocks: [
        { type: 'p', text: '**On websites that use CortIQ, in full mode and after analytics consent,** CortIQ can recognise the same browser across visits on that website. It computes a hash of browser properties (User-Agent, screen and window size, time zone, language and platform) with a secret value unique to the website, so the same browser gets a different value on every other website. It links page views, sessions and conversions to that value in a visitor profile, which can include a visitor type (human, AI agent or bot), segments and an engagement score. This is profiling under the GDPR. It lets the website owner see journeys and conversions, and is deleted after the website\'s retention period (default 365 days). Canvas and WebGL signals are not used. Cookieless mode builds no profile.' },
        { type: 'p', text: 'Bot classification labels requests as human or automated; it does not block anyone. A lead status sent from the website owner\'s CRM (section 9) is set by the website owner, not by CortIQ.' },
        { type: 'p', text: 'CortIQ makes no decisions based solely on automated processing that have legal or similarly significant effects on you (art. 22 GDPR). It does not identify companies or people from IP addresses and does not score individual leads.' },
        { type: 'p', text: '**For our own data** (cortiq.se and CortIQ accounts) we do no profiling and make no automated decisions.' },
      ],
    },
    {
      id: 'recipients',
      heading: '9. Recipients and processors',
      blocks: [
        { type: 'p', text: 'Our processors act only on our instructions. When we act for a website owner they are sub-processors, and the authoritative list is section 6 of our [Data Processing Agreement](/dpa/#sub-processors).' },
        {
          type: 'table',
          head: ['Recipient', 'What they do', 'What they receive'],
          rows: [
            ['Supabase, Inc. (USA)', 'Database, authentication and server functions', 'All data in CortIQ, stored on AWS in Stockholm (EU)'],
            ['Loopia AB (Sweden)', 'Web host for cortiq.se, which serves the dashboard and the tracking script file', 'Access log: IP address, User-Agent, file and time, used to deliver files and keep the site secure (section 3); not used for analytics'],
            ['Cloudflare, Inc. (USA)', 'Requests from the tracking script, aggregate script and consent banner pass through CortIQ\'s Cloudflare Worker on their way to our servers in the EU. Where the website owner enables the Cloudflare integration, Cloudflare also processes visitor IP addresses at its edge for security and bot classification (section 6.2)', 'Each request in transit, including the IP address. Cloudflare tells us the country (for the United States and Canada also the state or province), which we use to apply the privacy rules of the visitor\'s location and for country reports. Nothing is stored in the Worker. The country is an estimate: a VPN or proxy can make it wrong'],
            ['Resend (Plus Five Five, Inc., USA)', 'Email delivery: large report exports (over 10,000 rows), service emails and, if the website owner turns them on, site alerts and a weekly report', 'The recipient address and the message; for exports a download link that expires after one hour, not the report itself'],
            ['Anthropic (USA)', 'AI insights on the dashboard and AI review of bot traffic, with CortIQ\'s own key', 'Aggregated statistics for a site (page paths without query strings, counts, device breakdown, form conversion rates, monthly KPI figures). For the bot review: bot names, user agents of the detected bots, countries, page paths and counts. No visitor identifiers or IP addresses. Parts of a path that look like an email address, an ID or a token are masked; a path can still contain personal data if the website puts it there. Anthropic normally keeps prompts and outputs for up to 30 days, longer where needed to enforce its usage policy or required by law'],
            ['Browserless, Inc. (USA)','Hosted browser for Tracking Check and page screenshots. Tracking Check is currently used only by our own team', 'The address of the page to check, which it loads. No account details and no data about visitors to customer websites'],
          ],
        },
        { type: 'p', text: '**Services a website owner connects with its own account.** These providers act under the website owner\'s own agreement with them:' },
        {
          type: 'list',
          items: [
            '**Google Ads** (Enhanced Conversions for Leads) — when the website owner enables conversion feedback and marketing consent was given, a SHA-256 hash of the email plus the ad click ID (gclid) and conversion value are uploaded to the website owner\'s Google Ads account.',
            '**HubSpot** (CRM lead-quality feedback) — the website owner\'s HubSpot account sends CortIQ a contact\'s email address and lead status when the status changes. CortIQ hashes the email immediately on receipt and never stores it in plain text. The hash and lead status are kept only if they match a conversion recorded with marketing consent; otherwise they are discarded. If the website owner also names a “how did you hear about us?” property, its value is mapped to a source category in memory; only the category is kept, under the same matching rule (section 6.5).',
            '**Google Analytics, Search Console and Bing Webmaster Tools** — CortIQ reads reports from the website owner\'s own property and can send conversion events to Google Analytics.',
            '**Anthropic** (AI assistant and GEO analysis) — with the website owner\'s own API key, relevant analytics results are sent to the Claude API on the website owner\'s instruction.',
            '**Alert channels** (Telegram, webhooks) — alerts the website owner sets up are sent there, and can include a truncated IP address, country and referrer of a suspicious request.',
          ],
        },
        { type: 'p', text: 'We disclose personal data to authorities only when the law requires it. We do not sell personal data.' },
      ],
    },
    {
      id: 'transfers',
      heading: '10. Transfers outside the EU/EEA',
      blocks: [
        { type: 'p', text: 'Data in CortIQ is stored in the EU. The basis for transfers outside the EU/EEA, per provider:' },
        {
          type: 'table',
          head: ['Provider', 'Transfer and basis'],
          rows: [
            ['Supabase', 'Data is stored in Stockholm, but Supabase is a US company and may access it from outside the EEA. Standard Contractual Clauses (art. 46 GDPR) in Supabase\'s data processing agreement'],
            ['Loopia', 'Sweden; no transfer'],
            ['Cloudflare', 'Cloudflare\'s global network may process requests outside the EU/EEA. Standard Contractual Clauses (art. 46) in Cloudflare\'s data processing addendum, and the EU–US Data Privacy Framework (art. 45)'],
            ['Resend', 'USA. The EU–US Data Privacy Framework (art. 45), with Standard Contractual Clauses in Resend\'s data processing agreement'],
            ['Anthropic', 'USA. Standard Contractual Clauses (art. 46) in Anthropic\'s data processing addendum. What is sent is listed in section 9'],
            ['Browserless', 'The browser runs in Amsterdam, but Browserless stores and forwards data in the USA. Tracking Check is currently used only by our own team, so no customer account data and no data about visitors to customer websites reaches Browserless. We will state the transfer basis here before it opens to customers'],
            ['Services the website owner connects', 'The basis follows the website owner\'s own agreement with each provider'],
            ['Alert channels (Telegram, webhooks)', 'The website owner chooses these destinations and is responsible for the transfer basis; Telegram and webhook endpoints may be outside the EU/EEA'],
          ],
        },
        { type: 'p', text: 'You can get a copy of the safeguards by emailing info@expandtalk.se. We also limit what is transferred, for example by hashing email addresses and truncating IP addresses. AI and advertising features and the Cloudflare integration are optional and enabled by the website owner; advertising transfers additionally require the visitor\'s marketing consent.' },
      ],
    },
    {
      id: 'retention',
      heading: '11. How long we keep data',
      blocks: [
        {
          type: 'table',
          head: ['Data', 'Retention'],
          rows: [
            ['Visitor analytics and AI-bot traffic on a website: page views, sessions, interactions, heatmap data, form analytics, funnel steps, conversion events (including hashed email and click IDs), visitor profiles, AI referral records, AI-bot traffic, AI agent sessions and journeys', 'The retention period in the site\'s GDPR settings (default 365 days; 365 days for sites without settings). A daily job deletes older data'],
            ['Truncated IP on AI-bot records', '30 days'],
            ['Server-log (Cloudflare) records', '90 days, or the site\'s retention period if shorter'],
            ['Bot detection records and hourly bot statistics', '365 days'],
            ['Aggregate measurement: daily value and visit records (hash)', 'Deleted once the day has ended in the website\'s report time zone, normally within an hour, so about 26 hours after creation at most. IP address and User-Agent are not stored'],
            ['Aggregate measurement: daily totals', 'The site\'s retention period (default 365 days)'],
            ['Consent records (proof of consent)', '2 years. A consent choice itself expires earlier: 12 months after accepting, 6 months after choosing necessary only by default'],
            ['Consent choices reported by another consent tool', '90 days after the latest choice'],
            ['Account data', 'While the account exists; deleted within 30 days after closing'],
            ['API and MCP request logs', 'User-Agent 90 days; the rest until the API key is deleted. The IP address is not stored'],
            ['MCP tool-call log', '400 days, or until the site is deleted'],
            ['Tracking Check', 'Detailed observations 90 days; runs, findings and schedules until deleted'],
            ['Enterprise contact form', '12 months after your last contact with us'],
            ['Requests to exercise your rights', '1 year after the request is completed, at the latest 3 years'],
            ['Request logs at Supabase (API and database logs)', 'At most 90 days, depending on the Supabase plan'],
            ['Logs from CortIQ\'s Cloudflare Worker', 'At most 7 days'],
            ['Access logs at Loopia (web host for cortiq.se)', 'Loopia\'s own log retention; we will state the period here once Loopia has confirmed it'],
          ],
        },
        { type: 'p', text: 'Deleting a site from CortIQ deletes all of its data immediately. You can ask for earlier deletion at any time at info@expandtalk.se.' },
      ],
    },
    {
      id: 'security',
      heading: '12. Security',
      blocks: [
        {
          type: 'list',
          items: [
            'All traffic uses HTTPS/TLS.',
            'In visitor data, IP addresses are truncated before storage. Email addresses from forms on customer websites are hashed in the browser; those received from HubSpot are hashed on receipt.',
            'Row-level security in the database keeps each customer\'s data separate. Only the people who operate CortIQ have administrative access.',
            'Passwords are stored only as hashes by our authentication provider.',
            'cortiq.se sends an enforced Content Security Policy, and website owners can pin the tracking script with Subresource Integrity.',
          ],
        },
        { type: 'p', text: 'We report personal data breaches to the Swedish Authority for Privacy Protection (IMY) without undue delay and, where feasible, within 72 hours, unless the breach is unlikely to result in a risk to your rights. We inform you directly when the risk is high (art. 34). For data on customer websites, we inform the website owner without undue delay. More on [security](/security/).' },
      ],
    },
    {
      id: 'rights',
      heading: '13. Your rights',
      blocks: [
        { type: 'note', tone: 'info', text: '**Your right to object (art. 21).** You can object at any time to processing based on legitimate interest. For cortiq.se, your account and contact with us (sections 3–5), email info@expandtalk.se. For measurement on a website that uses CortIQ (sections 6.1–6.3), contact the owner of that website. The processing then stops unless there are compelling legitimate grounds that override your interests, or the data is needed for a legal claim.' },
        {
          type: 'table',
          head: ['Right', 'What it means'],
          rows: [
            ['Access (art. 15)', 'Get a copy of the personal data we hold about you'],
            ['Rectification (art. 16)', 'Have inaccurate data corrected'],
            ['Erasure (art. 17)', 'Have your data deleted, unless we must keep it'],
            ['Restriction (art. 18)', 'Have us limit how we use your data, for example while we check a disputed fact'],
            ['Portability (art. 20)', 'Get data you gave us, under contract or consent, in a structured, machine-readable form'],
            ['Objection (art. 21)', 'Object to processing based on legitimate interest (see the box above)'],
            ['Withdraw consent (art. 7(3))', 'At any time, through the cookie settings on the site'],
          ],
        },
        { type: 'p', text: '**How to use them:** email info@expandtalk.se with your name, email address and which right you want to use. We answer without undue delay and within one month. For complex or numerous requests we may extend this by two further months, and we tell you within the first month (art. 12(3) GDPR).' },
        { type: 'p', text: 'If your data was collected on a website that uses CortIQ, the website owner is the controller. Send your request to the website owner; we help them respond.' },
        { type: 'p', text: 'You can complain to a supervisory authority. In Sweden this is the Swedish Authority for Privacy Protection (Integritetsskyddsmyndigheten, IMY), [imy.se](https://www.imy.se/).' },
      ],
    },
    {
      id: 'california',
      heading: '14. California residents',
      blocks: [
        { type: 'p', text: 'This section is for California residents under the California Consumer Privacy Act (CCPA). It covers personal information we handle for ourselves: visitors to cortiq.se and CortIQ account holders. Data collected on a customer\'s website is processed on behalf of that website\'s owner under our Data Processing Agreement; send requests about it to the website owner (section 2).' },
        { type: 'p', text: '**Categories we collect, and why:**' },
        {
          type: 'list',
          items: [
            '**Identifiers:** email address and account ID (account holders); IP address (truncated before we store it in our database; our web host\'s access logs record it in full, section 9); a session identifier on cortiq.se after you accept statistics; API keys and request logs (section 4).',
            '**Sensitive personal information (account log-in):** email address and password. Our provider Supabase stores the password only as a hash. We use it only to give you access to your account and keep it secure.',
            '**Internet or other electronic network activity information:** pages viewed, clicks, scroll depth, referrer and device type on cortiq.se, only after you accept statistics; your use of the dashboard.',
            '**Geolocation data (approximate only):** country, and for the United States and Canada the state or province. We do not collect precise geolocation.',
          ],
        },
        { type: 'p', text: 'We collect this from you and your browser, to provide, secure and improve the service and cortiq.se, to answer your requests, and to meet legal obligations. In the past 12 months we disclosed identifiers, sensitive personal information (account log-in), internet or other electronic network activity information and geolocation data to the service providers in section 9, only to host, deliver and secure the service and to send emails you request; Anthropic receives only the statistics and bot data listed in section 9. Retention is described in section 11.' },
        { type: 'p', text: '**Sale and sharing:** we do not sell the personal information of cortiq.se visitors or account holders, and we do not share it for cross-context behavioral advertising. cortiq.se loads no advertising pixels or third-party tracking scripts. We have not sold or shared such information in the past 12 months, and we have no actual knowledge of selling or sharing the personal information of consumers under 16. We use or disclose sensitive personal information only for the purposes allowed by Cal. Code Regs. tit. 11, §7027(m), and not to infer characteristics about you.' },
        { type: 'p', text: '**Opt-out preference signals:** because we do not sell or share personal information, an opt-out preference signal such as Global Privacy Control has nothing to opt you out of on cortiq.se. If your browser sends it, the CortIQ script treats it as a refusal of marketing processing for that browser; it does not change statistics you accepted in the banner. You can turn Global Privacy Control on in your browser settings or with a browser extension. No advertising network or other third party collects personal information about your online activities over time and across websites through cortiq.se; our processors in section 9 act only on our behalf.' },
        { type: 'p', text: '**Your rights:**' },
        {
          type: 'list',
          items: [
            '**Know and access** the personal information we have collected about you, including its categories, sources, purposes, the categories of third parties we disclose it to, and the specific pieces of personal information we hold',
            '**Delete** personal information we collected from you, subject to certain exceptions',
            '**Correct** inaccurate personal information',
            '**Opt out** of sale or sharing, and **limit** the use of sensitive personal information (we do neither, as described above)',
            '**Not be discriminated or retaliated against** for using these rights',
          ],
        },
        { type: 'p', text: 'Email info@expandtalk.se with “California privacy request” in the subject. We confirm receipt within 10 business days and respond within 45 days; if we need up to 45 more days, we tell you why within the first 45 days. To verify your identity we match the details you give against what we hold, for example by replying to your account email address. You may use an authorized agent; we will ask for your signed permission and may ask you to verify your identity directly.' },
      ],
    },
    {
      id: 'cookies',
      heading: '15. Cookies and browser storage',
      blocks: [
        { type: 'p', text: 'A shorter overview is on the [cookies page](/cookies/). The CortIQ tracking script and the CortIQ consent banner set no cookies, in either mode. If a website uses another consent tool, that tool\'s own storage applies instead of the consent items below.' },
        {
          type: 'table',
          head: ['Name', 'Type', 'Purpose', 'Lifetime', 'Category'],
          rows: [
            ['`site_cookie_consent`', 'localStorage', 'Your consent choices, read by the tracking script before anything is measured, and by the aggregate script (section 6.3) to detect a refusal', '12 months after accepting, 6 months after choosing necessary only by default; you are then asked again', 'Necessary'],
            ['`user_consent`', 'sessionStorage', 'Copy of your consent choices for the current tab, set by the consent banner', 'Tab session', 'Necessary'],
            ['`site_consent`', 'Cookie', 'Your consent choice; set only by cortiq.se\'s own banner', '12 months', 'Necessary'],
            ['`cortiq_session_id`', 'sessionStorage', 'Per-session identifier. Not written on cookieless sites that choose memory only', 'Tab session', 'Analytics consent'],
            ['`cortiq_session_expires`', 'sessionStorage', 'When the session identifier expires after inactivity (default 30 minutes), so a new session can start. Not written on cookieless sites that choose memory only', 'Tab session', 'Analytics consent'],
            ['`_ciq_adp`', 'sessionStorage', 'Page-depth counter, written after analytics consent, in either mode, only for clients classified as automated', 'Tab session', 'Analytics consent'],
            ['`cortiq_click_ids`', 'sessionStorage', 'Ad click IDs from the landing URL; full mode only', 'Tab session', 'Marketing consent'],
            ['`theme`', 'localStorage', 'Light or dark theme on cortiq.se, only if you switch theme', 'Until cleared', 'Necessary'],
            ['`sb-…-auth-token`', 'localStorage', 'Login session for the dashboard, only when you log in', 'Until you log out', 'Necessary'],
          ],
        },
        { type: 'p', text: 'Withdrawing consent removes `cortiq_session_id`, `cortiq_session_expires` and `cortiq_click_ids`. The aggregate script (section 6.3), if enabled, writes nothing to your browser.' },
        { type: 'p', text: 'Tracker versions up to 5.5.15 send some requests directly to our server functions at supabase.co after analytics consent; that host, run by our provider Supabase behind Cloudflare, can then set a `__cf_bm` bot-protection cookie (HttpOnly, limited to the site you visit, 30 minutes). CortIQ does not read or use it.' },
        { type: 'p', text: '**Do Not Track and Global Privacy Control:** cortiq.se does not change its behaviour for a Do Not Track signal, because measurement on cortiq.se already waits for your choice in the banner. When your browser sends Global Privacy Control, the CortIQ script treats it as a refusal of marketing processing.' },
      ],
    },
    {
      id: 'not-without-consent',
      heading: '16. Techniques we do not use without consent',
      blocks: [
        { type: 'p', text: 'Without consent, CortIQ does **not** use:' },
        {
          type: 'list',
          items: [
            '**Analytics or advertising cookies** (CortIQ does not set Google Analytics or Facebook Pixel cookies such as `_ga` or `_fbp`)',
            '**Visitor analytics in cookieless or full mode** (sessions, clicks, scroll depth, heatmaps, form interactions)',
            '**Any storage on your device** for measurement (cookies, localStorage, sessionStorage)',
            '**Device fingerprinting for identification** (browser properties as in section 8, canvas, WebGL, font detection)',
            '**Identifiers that last longer than one day** (the IP + User-Agent hash in section 6.3 changes daily and is deleted once the day has ended)',
            '**Advertising click IDs** (`gclid`, `fbclid`, etc.)',
          ],
        },
        { type: 'note', tone: 'info', text: 'Cookieless operation does not remove the need for consent. Under the ePrivacy Directive, reading or storing information on a device for analytics requires consent, whether or not cookies are used and whether or not the script runs on the site\'s own domain. The exception is aggregate measurement (section 6.3). A website owner can turn it on; it stores nothing on your device and stops on a refusal or Global Privacy Control. Whether it needs consent is not settled, and the website owner decides.' },
      ],
    },
    {
      id: 'changes',
      heading: '17. Changes to this policy',
      blocks: [
        { type: 'p', text: 'We update this policy when our processing changes. The date at the top shows the latest version. If we make a material change, we tell account holders by email before the change takes effect. Earlier versions are in the public change history: [from 4 December 2026](https://github.com/ExpandTalk-Corporation/Cortiq/commits/main/src/content/privacy.ts) and [before that](https://github.com/ExpandTalk-Corporation/Cortiq/commits/main/src/pages/Privacy.tsx). If the English and Swedish versions differ, the English version applies.' },
      ],
    },
    {
      id: 'contact-us',
      heading: '18. Contact',
      blocks: [
        { type: 'p', text: 'Expandtalk Corporation AB, Parmmätaregatan 4B, 417 04 Göteborg, Sweden. Email: info@expandtalk.se.' },
      ],
    },
  ],
  related: [
    { label: 'Cookies and browser storage', path: '/cookies/' },
    { label: 'Terms of Service', path: '/terms/' },
    { label: 'Security', path: '/security/' },
  ],
};
