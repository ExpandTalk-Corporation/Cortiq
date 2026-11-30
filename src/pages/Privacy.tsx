import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import PublicNavigation from "@/components/PublicNavigation";
import PublicFooter from "@/components/PublicFooter";
import { useSEO } from "@/hooks/useSEO";
import { seoFor } from "@/marketing-routes";
import { Shield, CheckCircle, Mail, FileText, Database, Users, BarChart3, Megaphone, FileSearch } from "lucide-react";

const LAST_UPDATED = "November 30, 2026";

const Privacy = () => {
  useSEO(seoFor("/privacy/"));
  return (
    <div className="min-h-screen bg-background">
      <PublicNavigation />

      <div className="container mx-auto px-4 py-16 max-w-4xl">
        {/* Header */}
        <div className="text-center mb-16">
          <Badge className="mb-4 bg-gradient-primary text-white">
            Privacy Policy
          </Badge>
          <h1 className="text-4xl md:text-5xl font-black mb-6 text-gradient-primary">
            We Respect Your Privacy
          </h1>
          <p className="text-xl text-muted-foreground">
            Last updated: {LAST_UPDATED}
          </p>
        </div>

        <div className="space-y-8">
          {/* Introduction */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Shield className="h-6 w-6 text-primary" />
                <CardTitle>1. Introduction</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                CortIQ ("we", "us", "our") respects your privacy and is committed to protecting your personal data.
                This privacy policy explains how we collect and use data when you use our analytics platform.
              </p>
              <p className="text-muted-foreground leading-relaxed">
                Processing on websites that use CortIQ falls into four tiers:
              </p>
              <ul className="text-muted-foreground space-y-2 ml-4">
                <li>• <strong>Server-side, without device access</strong> — AI-agent and bot measurement and server/edge logs (section 3).</li>
                <li>• <strong>Aggregate measurement, only if the site operator enables it</strong> — daily page and source counts without storage on your device; stops on an explicit analytics refusal or Global Privacy Control (section 3C).</li>
                <li>• <strong>With analytics (Statistics) consent</strong> — visitor analytics in both Cookieless and Full mode (section 5).</li>
                <li>• <strong>With marketing consent</strong> — advertising click IDs and conversion feedback to ad platforms (section 5A).</li>
              </ul>
            </CardContent>
          </Card>

          {/* Data Controller */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <FileText className="h-6 w-6 text-primary" />
                <CardTitle>2. Data Controller</CardTitle>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-2 text-muted-foreground">
                <p><strong>Legal entity:</strong> Expandtalk Corporation AB</p>
                <p><strong>Product:</strong> CortIQ</p>
                <p><strong>Company registration number:</strong> 559358-8824</p>
                <p><strong>Registered office:</strong> Göteborg, Sweden</p>
                <p><strong>VAT number:</strong> SE559358882401</p>
                <p><strong>Registered address:</strong> Parmmätaregatan 4B, 417 04 Göteborg, Sweden</p>
                <p><strong>Email:</strong> info@expandtalk.se</p>
                <p className="text-sm mt-3">
                  For analytics data collected on our customers' websites, CortIQ acts as a
                  <strong> processor</strong> on behalf of the site operator (the controller). For our own
                  account, billing and platform data, CortIQ (Expandtalk Corporation AB) is the
                  <strong> controller</strong>.
                </p>
                <p className="text-sm mt-3">
                  <strong className="text-foreground">Visiting a website that uses CortIQ?</strong> The owner of that
                  website is the controller for the data collected about you there. Contact the website owner to
                  exercise your rights. If you contact us instead, we will forward your request to the website owner
                  and help them respond.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Server-Side Agent Measurement */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Shield className="h-6 w-6 text-primary" />
                <CardTitle>3A. Server-Side AI-Agent &amp; Bot Measurement (No device access)</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-accent text-white">Server-side</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                AI crawlers and agents are measured on the site operator&apos;s own server or edge (for example a
                Next.js, Netlify or Cloudflare function, Node middleware or the WordPress plugin), from the HTTP request
                the server already receives:
              </p>
              <ul className="space-y-3">
                {[
                  'Requests whose User-Agent matches a known crawler or bot, classified as training, agentic or citation traffic',
                  'Fetches of robots.txt and llms.txt',
                  'Requests to a hidden honeypot link in the server-rendered HTML, which is not visible to human visitors and is normally followed only by automated clients',
                  'Ordinary human requests are filtered out on the operator\'s server and never sent to CortIQ'
                ].map((item, index) => (
                  <li key={index} className="flex items-start space-x-3">
                    <CheckCircle className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />
                    <span className="text-muted-foreground">{item}</span>
                  </li>
                ))}
              </ul>
              <div className="bg-primary/5 p-4 rounded-lg mt-4">
                <ul className="text-sm text-muted-foreground space-y-2 ml-4">
                  <li>• Data per request: timestamp, URL path, referrer, User-Agent and the IP address truncated to /24 (IPv4) or /48 (IPv6) on the operator&apos;s server before it is sent. The truncated IP is cleared after 30 days.</li>
                  <li>• Nothing is stored on or read from the visitor&apos;s device.</li>
                  <li>• Used for crawler and AI-agent measurement and site protection — not for advertising or visitor profiling.</li>
                  <li>• The CortIQ script&apos;s in-browser bot checks (bot probe, honeypot, canary) are different: they read device properties, so they run only after analytics consent (section 5).</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Legal basis:</strong> the site operator, as controller, decides
                  the legal basis; typically this is legitimate interest (GDPR Art. 6(1)(f)) in understanding, managing
                  and protecting against automated traffic. Because the measurement only uses the HTTP request and does
                  not store or read information on the visitor&apos;s device, our assessment is that it is not covered by
                  the consent requirement in ePrivacy Directive Art. 5(3) (Swedish LEK chapter 9, section 28). The
                  request data is still personal data under the GDPR, and you may object to the processing (Art. 21
                  GDPR). This is our interpretation; supervisory authorities may take a different view.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Server & Edge Logs */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Database className="h-6 w-6 text-primary" />
                <CardTitle>3B. Server &amp; Edge Logs (Without consent)</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-accent text-white">Operations &amp; security</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                Every HTTP request produces a log entry on the web server, and — where the site operator enables the
                Cloudflare integration — at Cloudflare's edge. CortIQ processes these raw logs for technical
                operation, security and bot classification.
              </p>

              <div className="bg-primary/10 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Data in a log entry</h4>
                <p className="text-sm text-muted-foreground mb-2">
                  For requests classified as automated (crawlers, AI bots, scrapers, monitoring) CortIQ stores:
                </p>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Timestamp</strong> of the request</li>
                  <li>• <strong>HTTP method and URL path</strong> without query string (e.g. GET /products/product-123)</li>
                  <li>• <strong>HTTP status code</strong> (200, 404, 500)</li>
                  <li>• <strong>User-Agent</strong> (used for crawler and bot classification)</li>
                  <li>• <strong>Referrer</strong></li>
                  <li>• <strong>Country</strong>, derived from the IP address</li>
                  <li>• <strong>Truncated IP address</strong> — truncated to /24 (IPv4) or /48 (IPv6) before CortIQ stores it; the full IP address is not stored</li>
                  <li>• <strong>Request identifier</strong> (e.g. Cloudflare Ray ID) and load time</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-2">
                  CortIQ&apos;s server adapters send only bot-like requests (section 3A). With the Cloudflare log
                  integration, for requests that look human or cannot be classified, CortIQ keeps only an anonymous count:
                  timestamp, method, status code, country and whether it was a file request. No user agent,
                  referrer, IP subnet, request identifier or URL is stored for those requests.
                </p>
                <p className="text-xs text-muted-foreground mt-2 italic">
                  <strong>Retention:</strong> see section 9.
                </p>
              </div>

              <div className="bg-primary/5 p-4 rounded-lg mt-4">
                <ul className="text-sm text-muted-foreground space-y-2 ml-4">
                  <li>• Log processing sets nothing on the visitor's device.</li>
                  <li>• Log data is used to operate the service, detect errors and attacks, and classify crawlers and AI bots (which typically do not execute JavaScript and are only visible in logs).</li>
                  <li>• Log data is not used to build visitor profiles and is not shared with advertising recipients.</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Legal basis (our assessment):</strong> legitimate interest
                  (GDPR Art. 6.1.f) in operating and securing the service. Server logging does not involve storing or
                  reading information on the visitor's device.
                </p>
              </div>

            </CardContent>
          </Card>

          {/* Aggregate Measurement */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <BarChart3 className="h-6 w-6 text-primary" />
                <CardTitle>3C. Aggregate Measurement (Optional, set by the site operator)</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-accent text-white">Opt-in by site operator</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                A site operator can turn on aggregate measurement for its site. It is off by default. When it is on, a
                small script on the site counts page views without waiting for a consent choice. It writes nothing to
                your device (no cookies, localStorage or sessionStorage), sets no identifier and reads no
                device-fingerprinting signals.
              </p>
              <div className="bg-primary/10 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">What is sent to CortIQ</h4>
                <p className="text-sm text-muted-foreground">
                  For each page view: the page address without query string, the referring page, UTM campaign values
                  (source, medium, campaign) and the time the page was in the foreground. When you submit a form that
                  the site operator has set up as a goal, the goal is sent too. As with any web request, your browser
                  also transmits your IP address and browser User-Agent.
                </p>
              </div>
              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">What CortIQ does with it</h4>
                <ul className="text-sm text-muted-foreground space-y-2 ml-4">
                  <li>• Your IP address and User-Agent are combined with a random value that changes every day (UTC) into a one-way hash. CortIQ does not store or log the IP address or User-Agent. Only the device type (desktop, mobile or tablet) is kept.</li>
                  <li>• The referrer is reduced to its domain. Requests from known bots and automated browsers are discarded.</li>
                  <li>• Parts of the page address, UTM values and form names that look like an email address, a long number or an ID are replaced (for example <code>/order/:id</code>) or dropped before anything is counted.</li>
                  <li>• For the current day, the hash is used to count visits (a new visit starts after 30 minutes of inactivity or when you arrive from a new referrer or campaign): entry page, referrer domain, UTM values, device type, goals reached, number of page views and time in the foreground.</li>
                  <li>• Once the day has ended, the daily value and these visit records are deleted, normally within an hour after midnight UTC. After that, the hash cannot be recomputed or linked across days.</li>
                  <li>• Only daily totals are kept: page views per page and per country, and visits, visitors, engagement and conversions per traffic source and device type. The country is derived from the IP address when the request passes through CortIQ&apos;s Cloudflare Worker (section 5); otherwise no country is recorded.</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">What is not done:</strong> no cookies or other storage on your
                  device, no identifier across days, no visitor profile, no clicks, scroll depth, heatmaps, session
                  replay or advertising click IDs.
                </p>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Reading your consent choice:</strong> the script reads the
                  consent choice stored by the site&apos;s consent tool, but only to detect a refusal. It recognises the
                  CortIQ consent banner, Cookiebot and Google Consent Mode (<code>analytics_storage</code> updated to
                  denied). It also reads your browser&apos;s Global Privacy Control setting. A Consent Mode default of
                  denied, which sites set before you have made a choice, is not treated as a refusal. Some consent
                  tools repeat an earlier refusal only as such a default; the script does not detect that refusal
                  unless the tool also reports it as an update.
                </p>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Legal basis:</strong> the site operator, as controller, decides
                  whether to use aggregate measurement and on what legal basis; typically this is legitimate interest
                  (GDPR Art. 6(1)(f)) in knowing how its website is used. Legitimate interest is not available to public
                  authorities in the performance of their tasks. Whether the consent requirement in ePrivacy Directive
                  Art. 5(3) (Swedish LEK chapter 9, section 28) applies is not settled. The script stores nothing on
                  your device, but it reads the stored consent choice and instructs your browser to send the data
                  above. The European Data Protection Board (EDPB) treats such script-triggered sending as access to
                  the device (Guidelines 2/2023). The site operator makes this assessment.
                </p>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Your right to object (Art. 21 GDPR):</strong> refuse analytics
                  (Statistics) in the site&apos;s consent tool, or turn on Global Privacy Control in your browser.
                  Nothing more is then sent. Data already sent stays in that day&apos;s count and in the daily totals.
                  If the site uses a consent tool other than those listed above, use Global Privacy Control or contact
                  the site operator.
                </p>
                <p className="text-xs text-muted-foreground mt-2 italic">
                  <strong>Retention:</strong> see section 9.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Public Tools */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <FileSearch className="h-6 w-6 text-primary" />
                <CardTitle>3D. Public Tools</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-accent text-white">No account needed</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="bg-primary/10 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">GTM container audit</h4>
                <p className="text-sm text-muted-foreground">
                  The GTM container audit at /gtm-audit/ runs in the visitor&apos;s browser; the uploaded file is not sent
                  to CortIQ. After each audit the page sends anonymous totals — the number of tags in a range, counts per
                  tag type, known vendor, finding and migration class, and the audit engine version — which CortIQ adds
                  to daily counters. No tag names, container IDs, domains, URLs, IP addresses or User-Agents are stored
                  in the counters, and nothing is stored on the visitor&apos;s device.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* First-Party Data Collection */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Users className="h-6 w-6 text-primary" />
                <CardTitle>4. First-Party Data from Logged-In Users</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-primary text-white">Contractual basis</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                For <strong>logged-in users</strong>, we collect data necessary to provide the service:
              </p>
              <ul className="space-y-3">
                {[
                  'Email address (from registration form)',
                  'CRM events (purchases, bookings, interactions)',
                  'User activity linked to your account',
                  'Data you consciously submit via forms',
                  'Platform usage to improve the service'
                ].map((item, index) => (
                  <li key={index} className="flex items-start space-x-3">
                    <CheckCircle className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />
                    <span className="text-muted-foreground">{item}</span>
                  </li>
                ))}
              </ul>
              <div className="bg-primary/5 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground mb-2">
                  <strong className="text-foreground">Legal Basis:</strong>
                </p>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Contractual basis</strong> (GDPR Art. 6.1.b) - Necessary to provide the service</li>
                  <li>• <strong>Legitimate interest</strong> (GDPR Art. 6.1.f) - Improve platform based on user activity</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-2">
                  <strong className="text-foreground">Retention:</strong> we keep account data for as long as your
                  account exists. When you close your account, it is deleted within 30 days, unless the law requires
                  us to keep it longer.
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  <strong className="text-foreground">API and MCP requests:</strong> if you use the CortIQ REST API or
                  MCP server with your API key, we log each request (endpoint, response time, IP address and user agent)
                  to secure the service and enforce rate limits. We are the controller, the legal basis is legitimate
                  interest (GDPR Art. 6(1)(f)). The IP address and user agent are cleared after 90 days; the rest
                  of the log is deleted together with the API key.
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  <strong className="text-foreground">Note:</strong> This covers account holders of the CortIQ
                  platform. It is separate from the visitor analytics in section 5, which requires consent, and from
                  the optional aggregate measurement in section 3C.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Visitor Analytics with Consent */}
          <Card className="glass shadow-elegant border-accent/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <BarChart3 className="h-6 w-6 text-accent" />
                <CardTitle>5. Visitor Analytics (Requires analytics consent)</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-primary text-white">With your approval</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                Visitor analytics in Cookieless and Full mode starts <strong>only after you grant analytics
                (Statistics) consent</strong>. (The optional aggregate measurement in section 3C works differently.)
                This covers:
              </p>
              <ul className="space-y-3">
                {[
                  'Page views and most visited pages',
                  'AI referrals — when a visit arrives from an AI service such as ChatGPT or Perplexity (referring site, landing page with UTM parameters only, device type, time on page)',
                  'Referrers and traffic sources (including UTM parameters)',
                  'Sessions, device type, browser and country (for the United States and Canada also state or province), derived from the IP address or, if that is unavailable, estimated from the browser time zone',
                  'Clicks and link clicks',
                  'Scroll depth and heatmaps',
                  'Form interactions and form submissions. Field content is not captured, with one exception in Full mode, only if the site operator sets it up: when a form asks how you heard about the site, the option you select in that one list or choice field is stored as a source category from a fixed list (for example "search engine" or "podcast"). No other field is read for this, and free text is never read for it. (Hashing of an email address with marketing consent is described in section 5A.)',
                  'E-commerce events and conversions',
                  'Funnel steps: the order of events within one visit (for example product page, cart, checkout), so the site can see how many visits reach each step. Reports count visits, not people.',
                  'In-browser bot checks — bot probe (device capability signals, sent only for clients that look automated), honeypot and canary links'
                ].map((item, index) => (
                  <li key={index} className="flex items-start space-x-3">
                    <CheckCircle className="h-5 w-5 text-accent flex-shrink-0 mt-0.5" />
                    <span className="text-muted-foreground">{item}</span>
                  </li>
                ))}
              </ul>

              <div className="grid md:grid-cols-2 gap-4">
                <div className="bg-accent/5 p-4 rounded-lg">
                  <h4 className="font-semibold mb-2 text-foreground">Cookieless mode</h4>
                  <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                    <li>• No cookies</li>
                    <li>• No device fingerprinting</li>
                    <li>• No cross-visit or cross-site profile</li>
                    <li>• Session identifier in sessionStorage (deleted when the tab closes); held in memory only if the site chooses that</li>
                    <li>• No advertising click IDs</li>
                    <li>• Still requires consent</li>
                  </ul>
                </div>
                <div className="bg-accent/5 p-4 rounded-lg">
                  <h4 className="font-semibold mb-2 text-foreground">Full mode</h4>
                  <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                    <li>• Session identifier in sessionStorage (deleted when the tab closes)</li>
                    <li>• Visitor identification across page views, used to link sessions and conversions</li>
                    <li>• Marketing features only with marketing consent (section 5A)</li>
                  </ul>
                </div>
              </div>

              <div className="bg-accent/5 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground">
                  <strong className="text-foreground">Legal basis:</strong> consent (GDPR Art. 6.1.a; ePrivacy
                  Directive Art. 5.3).
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  <strong className="text-foreground">Withdrawal:</strong> you can withdraw consent at any time via
                  the site's cookie settings. Tracking stops immediately, and the session identifier and any stored
                  click IDs are cleared from your browser. Withdrawal does not affect processing carried out before it.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Marketing with Consent */}
          <Card className="glass shadow-elegant border-accent/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Megaphone className="h-6 w-6 text-accent" />
                <CardTitle>5A. Marketing &amp; Advertising Measurement (Requires marketing consent)</CardTitle>
              </div>
              <Badge className="w-fit bg-gradient-primary text-white">With your approval</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                In Full mode, and only if you grant <strong>marketing</strong> consent, CortIQ may also process:
              </p>
              <ul className="space-y-2 text-muted-foreground text-sm ml-4">
                <li>• Advertising click IDs from the page URL (<code>gclid</code>, <code>fbclid</code>, <code>msclkid</code>, <code>ttclid</code>, <code>li_fat_id</code>), kept in sessionStorage for the tab session and linked to conversions.</li>
                <li>• Conversion feedback to advertising platforms (e.g. Google Ads Enhanced Conversions), using a SHA-256 hash of an email address submitted in a form together with the click ID (section 5B). The tracking script hashes the email in the browser; the plain email is not sent to CortIQ.</li>
                <li>• Linking your answer to &quot;how did you hear about us?&quot; — if the site operator connects HubSpot and asks this question there, the email hash is used to link your answer to your conversion. Only a source category from a fixed list is stored; the answer as written is not stored, and the category is not sent to advertising platforms or AI services.</li>
                <li>• Canvas/WebGL device signals for visitor identification — only where the site operator has explicitly enabled this feature.</li>
              </ul>
              <p className="text-sm text-muted-foreground">
                None of the above runs in Cookieless mode or without marketing consent.
              </p>
              <div className="bg-accent/5 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground">
                  <strong className="text-foreground">Legal basis:</strong> consent (GDPR Art. 6.1.a; ePrivacy
                  Directive Art. 5.3).
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Third-Party Recipients */}
          <Card className="glass shadow-elegant border-accent/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Users className="h-6 w-6 text-accent" />
                <CardTitle>5B. Third-Party Recipients &amp; Processors</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                Our processors (sub-processors, when we act for a site operator). The authoritative list is section 6
                of our{" "}
                <a href="https://github.com/ExpandTalk-Corporation/Cortiq/blob/main/DPA.md" className="text-primary underline" target="_blank" rel="noopener noreferrer">Data Processing Agreement</a>:
              </p>
              <ul className="space-y-3 text-muted-foreground text-sm ml-4">
                <li>• <strong>Supabase</strong> (Supabase, Inc., USA) — database, authentication and server functions for all data. Data is stored on AWS in Stockholm (EU).</li>
                <li>• <strong>Loopia</strong> (Loopia AB, Sweden) — web host for cortiq.se, which serves the dashboard and the tracking script file. When a browser loads the script, Loopia&apos;s access log records the IP address, user agent, file and time. This is needed to deliver the file (the transmission exception in Chapter 9, Section 28 of the Electronic Communications Act); our legal basis for the log is legitimate interest in running and securing the service (Art. 6(1)(f) GDPR), and it is not used for analytics.</li>
                <li>• <strong>Resend</strong> (Plus Five Five, Inc., USA) — email delivery of large report exports (over 10,000 rows); Resend receives the recipient address and a download link that expires after one hour, not the report itself.</li>
                <li>• <strong>Cloudflare</strong> (Cloudflare, Inc., USA) — requests from the CortIQ tracking script, aggregate script and consent banner pass through CortIQ&apos;s Cloudflare Worker on their way to our servers in the EU. Cloudflare sees each request in transit, including the IP address, and tells us the visitor&apos;s country – for the United States and Canada also the state or province. We use it to apply the privacy rules of the visitor&apos;s location and for country reports. Nothing is stored in the Worker, and we do not store the full IP address. The country is an estimate: a VPN or proxy can make it wrong. When the operator enables the Cloudflare integration, Cloudflare also processes visitor IP addresses at its edge for security and bot classification (section 3B).</li>
                <li>• <strong>Anthropic</strong> (USA) — AI insights on the dashboard use CortIQ&apos;s own key and receive aggregated statistics for a site (page paths without query strings, counts, device breakdown, form conversion rates, monthly KPI figures). No visitor identifiers, IP addresses or email addresses are sent.</li>
              </ul>
              <p className="text-muted-foreground leading-relaxed">
                Services that a site operator connects with its own account. These providers act under the
                operator&apos;s own agreement with them:
              </p>
              <ul className="space-y-3 text-muted-foreground text-sm ml-4">
                <li>• <strong>Anthropic</strong> (AI assistant &amp; GEO analysis, USA) — when the operator uses AI features with their own Anthropic API key, relevant analytics results are sent to the Claude API on the operator&apos;s instruction.</li>
                <li>• <strong>Google Ads</strong> (Enhanced Conversions for Leads, USA) — when the operator enables conversion feedback and marketing consent was given, a SHA-256 hash of the email plus the ad click ID (gclid) and conversion value are uploaded to the operator&apos;s Google Ads account.</li>
                <li>• <strong>HubSpot</strong> (CRM lead-quality feedback) — when the operator connects HubSpot, the operator&apos;s HubSpot account sends CortIQ a contact&apos;s email address and lead status when the status changes. CortIQ hashes the email immediately on receipt and never stores it in plain text. The hash and lead status are kept only if they match a conversion recorded with marketing consent; otherwise they are discarded. If the operator also names a &quot;how did you hear about us?&quot; property, its value is mapped to a source category in memory; only the category is kept, under the same matching rule (section 5A).</li>
                <li>• <strong>Google Analytics and Search Console</strong> — when the operator connects its own property, CortIQ reads reports from it and can send conversion events to it.</li>
              </ul>
              <div className="bg-accent/5 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground">
                  Note: a SHA-256 hash of an email address is still considered personal data
                  (pseudonymised) under GDPR. Advertising uploads occur only where marketing consent
                  was given at capture time.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* International Transfers */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>5C. International Data Transfers</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-muted-foreground">
              <p className="leading-relaxed">
                Analytics data is stored in the EU. The basis for transfers outside the EU/EEA, per processor:
              </p>
              <ul className="text-sm space-y-2 ml-4">
                <li>• <strong>Supabase</strong> — data is stored in Stockholm, but Supabase is a US company and may access it from outside the EEA. Such transfers rely on the European Commission&apos;s Standard Contractual Clauses (Art. 46 GDPR) in Supabase&apos;s data processing agreement.</li>
                <li>• <strong>Loopia</strong> — Sweden; no transfer.</li>
                <li>• <strong>Resend</strong> — USA; the EU–US Data Privacy Framework (Art. 45 GDPR), with Standard Contractual Clauses in Resend&apos;s data processing agreement.</li>
                <li>• <strong>Anthropic</strong> — USA; Standard Contractual Clauses (Art. 46 GDPR) in Anthropic&apos;s data processing addendum. Only aggregated statistics are sent.</li>
                <li>• <strong>Cloudflare</strong> — Cloudflare&apos;s global network, which may process requests outside the EU/EEA; Standard Contractual Clauses (Art. 46 GDPR) in Cloudflare&apos;s data processing addendum, and the EU–US Data Privacy Framework (Art. 45 GDPR).</li>
                <li>• <strong>Services the operator connects</strong> (Anthropic, Google, HubSpot) — the transfer basis follows the operator&apos;s own agreement with each provider.</li>
              </ul>
              <p className="text-sm">
                We also limit what is transferred, for example by hashing email addresses and truncating IP
                addresses. AI and advertising features and the Cloudflare integration are optional and enabled by the
                site operator; advertising transfers additionally require the visitor&apos;s marketing consent.
              </p>
            </CardContent>
          </Card>

          {/* Cookies */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>6. Cookies &amp; Browser Storage</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div>
                <h4 className="font-semibold mb-2">A. On websites that use CortIQ</h4>
                <p className="text-sm text-muted-foreground mb-3">
                  The CortIQ tracking script and the CortIQ consent banner use the following. If the site operator
                  uses a different consent tool, that tool's own storage applies instead of the consent items.
                </p>
                <h5 className="font-semibold text-sm mb-1">Necessary (always active)</h5>
                <ul className="text-muted-foreground space-y-1 ml-4 mb-3">
                  <li>• <code>site_cookie_consent</code> (localStorage) - Your consent choices, read by the tracking script before anything is measured, and by the aggregate script (section 3C) to detect a refusal (Lifetime: 12 months after accepting, 6 months after choosing necessary only by default; you are then asked again)</li>
                  <li>• <code>user_consent</code> (sessionStorage) - Copy of your consent choices for the current tab, set by the consent banner (Lifetime: tab session)</li>
                </ul>
                <h5 className="font-semibold text-sm mb-1">Analytical (requires analytics consent)</h5>
                <ul className="text-muted-foreground space-y-1 ml-4 mb-3">
                  <li>• <code>cortiq_session_id</code> (sessionStorage) - Per-session identifier (Lifetime: tab session). Not written on Cookieless sites that choose memory only.</li>
                  <li>• <code>cortiq_session_expires</code> (sessionStorage) - When the session identifier expires after inactivity (default 30 minutes), so a new session can start (Lifetime: tab session). Not written on Cookieless sites that choose memory only.</li>
                  <li>• <code>_ciq_adp</code> (sessionStorage) - Page-depth counter, written after analytics consent, in either mode, only for clients classified as automated (Lifetime: tab session)</li>
                </ul>
                <h5 className="font-semibold text-sm mb-1">Marketing (requires marketing consent, Full mode only)</h5>
                <ul className="text-muted-foreground space-y-1 ml-4">
                  <li>• <code>cortiq_click_ids</code> (sessionStorage) - Ad click IDs from the landing URL (Lifetime: tab session)</li>
                </ul>
              </div>
              <div>
                <h4 className="font-semibold mb-2">B. On cortiq.se</h4>
                <p className="text-sm text-muted-foreground mb-3">
                  Our own website does not load Google Analytics, advertising pixels or other third-party tracking
                  scripts. It measures itself with the CortIQ tracking script in Cookieless mode, which loads only
                  after you accept statistics in our banner and is not used on the dashboard or login pages. It sets only:
                </p>
                <ul className="text-muted-foreground space-y-1 ml-4">
                  <li>• <code>site_cookie_consent</code> (localStorage), <code>site_consent</code> (cookie, 12 months) and <code>user_consent</code> (sessionStorage) - Your consent choices on cortiq.se</li>
                  <li>• <code>cortiq_session_id</code> and <code>cortiq_session_expires</code> (sessionStorage) - Session identifier, only after you accept statistics (Lifetime: tab session)</li>
                  <li>• <code>theme</code> (localStorage) - Light/dark theme, only if you switch theme</li>
                  <li>• <code>sb-…-auth-token</code> (localStorage) - Login session for the dashboard, only when you log in</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-3">
                  <strong className="text-foreground">Do Not Track and Global Privacy Control:</strong> cortiq.se does
                  not change its behaviour for a Do Not Track signal, because measurement on cortiq.se already waits for
                  your choice in the banner; when your browser sends Global Privacy Control, the CortIQ script treats it
                  as a refusal of marketing processing, and cortiq.se does not sell personal information or share it
                  for cross-context behavioral advertising (section 7A). No advertising network or other third party
                  collects personal information about your online activities over time and across websites through
                  cortiq.se; our processors in section 5B act only on our behalf.
                </p>
              </div>
              <p className="text-sm text-muted-foreground">
                The CortIQ tracking script and the CortIQ consent banner set no cookies, in either mode. Tracker versions up to 5.5.15 send some requests directly to our server
                functions at supabase.co after analytics consent; that host, run by our provider Supabase behind Cloudflare,
                can then set a <code>__cf_bm</code> bot-protection cookie (HttpOnly, limited to the site you visit, 30 minutes).
                CortIQ does not read or use it. In both modes
                the script keeps a session identifier in sessionStorage after analytics consent. A Cookieless site can choose
                memory only; the script then stores nothing for human visitors, and only clients classified as automated get
                the <code>_ciq_adp</code> counter. The
                <code> site_consent</code> cookie above is set only by cortiq.se&apos;s own banner.
                Analytical and marketing storage is written only after the corresponding consent. Withdrawing consent removes
                <code> cortiq_session_id</code>, <code>cortiq_session_expires</code> and <code>cortiq_click_ids</code>. The aggregate script (section 3C),
                if enabled, writes nothing to your browser.
              </p>
            </CardContent>
          </Card>

          {/* User Rights */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>7. Your Rights Under GDPR</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground">You have the following rights:</p>
              <ul className="space-y-2 text-muted-foreground">
                <li>✓ <strong>Right of access</strong> (Art. 15 GDPR) - Request a copy of your data</li>
                <li>✓ <strong>Right to erasure</strong> (Art. 17 GDPR) - Request deletion of your data</li>
                <li>✓ <strong>Right to rectification</strong> (Art. 16 GDPR) - Correct inaccurate data</li>
                <li>✓ <strong>Right to restriction of processing</strong> (Art. 18 GDPR) - Ask us to limit how we use your data, for example while we check a disputed fact</li>
                <li>✓ <strong>Right to object</strong> (Art. 21 GDPR) - Object to processing based on legitimate interest (sections 3A, 3B and 3C)</li>
                <li>✓ <strong>Right to data portability</strong> (Art. 20 GDPR) - Get your data in structured form</li>
                <li>✓ <strong>Right to withdraw consent</strong> (Art. 7.3 GDPR) - At any time, via the site's cookie settings</li>
              </ul>
              <div className="bg-muted/50 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground mb-2">
                  <strong className="text-foreground">How to exercise your rights:</strong>
                </p>
                <ol className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>1. Send an email to: info@expandtalk.se</li>
                  <li>2. Include: Your name, email, and which right you want to exercise</li>
                  <li>3. We will respond within one month. For complex or numerous requests, we may extend this by two further months; we will tell you within the first month (Art. 12.3 GDPR)</li>
                </ol>
                <p className="text-sm text-muted-foreground mt-2">
                  If your data was collected on a website that uses CortIQ, the website owner is the controller.
                  Send your request to the website owner; we help them respond (section 2).
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  You also have the right to lodge a complaint with a supervisory authority, in Sweden
                  Integritetsskyddsmyndigheten (IMY).
                </p>
              </div>
            </CardContent>
          </Card>

          {/* California */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>7A. California Residents</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                This section is for California residents under the California Consumer Privacy Act (CCPA). It covers
                personal information we handle for ourselves: visitors to cortiq.se and CortIQ account holders. Data
                collected on a customer&apos;s website is processed on behalf of that website&apos;s owner under our Data
                Processing Agreement;
                send requests about it to the website owner (section 2).
              </p>
              <div className="bg-muted/50 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Categories we collect, and why</h4>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Identifiers:</strong> email address and account ID (account holders); IP address (truncated before we store it in our database; our web host&apos;s access logs record it in full, section 5B); a session identifier on cortiq.se after you accept statistics; API keys and request logs (section 4).</li>
                  <li>• <strong>Sensitive personal information (account log-in):</strong> email address and password. Our provider Supabase stores the password only as a hash. We use it only to give you access to your account and keep it secure.</li>
                  <li>• <strong>Internet or other electronic network activity information:</strong> pages viewed, clicks, scroll depth, referrer and device type on cortiq.se, only after you accept statistics; your use of the dashboard.</li>
                  <li>• <strong>Geolocation data (approximate only):</strong> country, and for the United States and Canada the state or province. We do not collect precise geolocation.</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-2">
                  We collect this from you and your browser, to provide, secure and improve the service and cortiq.se,
                  to answer your requests, and to meet legal obligations. In the past 12 months we disclosed
                  identifiers, sensitive personal information (account log-in), internet or other electronic network
                  activity information and geolocation data to the service providers in section 5B, only to host,
                  deliver and secure the service and to send emails you request; Anthropic receives only aggregated
                  statistics. Retention is described in section 9.
                </p>
              </div>
              <div className="bg-muted/50 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Sale and sharing</h4>
                <p className="text-sm text-muted-foreground">
                  We do not sell the personal information of cortiq.se visitors or account holders, and we do not share
                  it for cross-context behavioral advertising. cortiq.se loads no advertising pixels or third-party
                  tracking scripts. We have not sold or shared such information in the past 12 months, and we have no
                  actual knowledge of selling or sharing the personal information of consumers under 16. We use or
                  disclose sensitive personal information only for the purposes allowed by Cal. Code Regs. tit. 11,
                  §7027(m), and not to infer characteristics about you.
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  <strong className="text-foreground">Opt-out preference signals:</strong> because we do not sell or
                  share personal information, an opt-out preference signal such as Global Privacy Control has nothing
                  to opt you out of on cortiq.se. If your browser sends it, the CortIQ script treats it as a refusal of
                  marketing processing for that browser; it does not change statistics you accepted in the banner. You
                  can turn Global Privacy Control on in your browser settings or with a browser extension.
                </p>
              </div>
              <div className="bg-muted/50 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Your rights and how to use them</h4>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Know and access</strong> the personal information we have collected about you, including its categories, sources, purposes, the categories of third parties we disclose it to, and the specific pieces of personal information we hold</li>
                  <li>• <strong>Delete</strong> personal information we collected from you, subject to certain exceptions</li>
                  <li>• <strong>Correct</strong> inaccurate personal information</li>
                  <li>• <strong>Opt out</strong> of sale or sharing, and <strong>limit</strong> the use of sensitive personal information (we do neither, as described above)</li>
                  <li>• <strong>Not be discriminated or retaliated against</strong> for using these rights</li>
                </ul>
                <p className="text-sm text-muted-foreground mt-2">
                  Email info@expandtalk.se with &quot;California privacy request&quot; in the subject. We confirm receipt
                  within 10 business days and respond within 45 days; if we need up to 45 more days, we tell you why
                  within the first 45. To verify your identity we match the details you give against what we hold, for
                  example by replying to your account email address. You may use an authorized agent; we will ask for
                  your signed permission and may ask you to verify your identity directly.
                </p>
                <p className="text-sm text-muted-foreground mt-2">
                  If we make a material change to this policy, we will update the date at the top and tell account
                  holders by email before the change takes effect.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Data Security */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>8. Data Security</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground mb-4">We use the following security measures:</p>
              <ul className="space-y-2 text-muted-foreground">
                <li>🔒 <strong>Encryption:</strong> All data is transferred via HTTPS/TLS</li>
                <li>🔒 <strong>IP truncation:</strong> IP addresses are truncated before storage</li>
                <li>🔒 <strong>Access control:</strong> Only authorized personnel have access; row-level security isolates each customer's data</li>
                <li>🔒 <strong>Supabase:</strong> Data storage in the EU</li>
              </ul>
            </CardContent>
          </Card>

          {/* Data Retention */}
          <Card className="glass shadow-elegant">
            <CardHeader>
              <CardTitle>9. Data Retention &amp; Automatic Deletion</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Visitor analytics and AI-bot traffic</h4>
                <p className="text-sm text-muted-foreground mb-2">
                  A daily job deletes data older than the site's retention period. One period per site applies to all
                  of the following: page views, sessions, interactions, heatmap data, form analytics, conversion
                  events (including hashed email and click IDs), visitor profiles, AI referral records, AI-bot
                  traffic, and AI agent sessions and journeys.
                </p>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Retention period:</strong> the value in the site's GDPR settings (default 365 days)</li>
                  <li>• <strong>Sites without GDPR settings:</strong> 365 days</li>
                  <li>• <strong>Truncated IP on AI-bot records:</strong> cleared after 30 days</li>
                </ul>
              </div>

              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Aggregate measurement (only if the site operator enables it)</h4>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Daily value and visit records (hash):</strong> deleted once the UTC day has ended, normally within an hour after midnight UTC, so no more than about 25 hours after creation</li>
                  <li>• <strong>IP address and User-Agent:</strong> not stored by CortIQ; only the device type is kept</li>
                  <li>• <strong>Daily totals (page views, visits, sources, countries, conversions):</strong> the value in the site's GDPR settings (default 365 days), and deleted when the site is deleted from CortIQ</li>
                </ul>
              </div>

              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Server logs and bot detection</h4>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Server-log (Cloudflare) records:</strong> 90 days, or the site's retention period if shorter</li>
                  <li>• <strong>Bot detection records:</strong> 365 days</li>
                  <li>• <strong>Hourly bot statistics (aggregated):</strong> 365 days</li>
                </ul>
              </div>

              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Consent and data-subject requests</h4>
                <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                  <li>• <strong>Consent records (proof of consent):</strong> 2 years, to demonstrate consent under GDPR Art. 7.1. This is separate from how long a consent choice is valid: an accepted choice expires after 12 months and a necessary-only choice after 6 months by default, after which you are asked again.</li>
                  <li>• <strong>Data-subject requests:</strong> 3 years, or 1 year after a request is completed</li>
                </ul>
              </div>

              <div className="bg-primary/5 p-4 rounded-lg">
                <h4 className="font-semibold mb-2 text-foreground">Hosting providers</h4>
                <p className="text-sm text-muted-foreground">
                  Request logs held by our hosting providers (Supabase, Loopia and, where enabled, Cloudflare) follow
                  those providers' own log retention. Deleting a site from CortIQ deletes all of its data immediately.
                </p>
              </div>

              <p className="text-sm text-muted-foreground mt-4">
                You can request earlier deletion at any time by contacting info@expandtalk.se.
              </p>
            </CardContent>
          </Card>

          {/* Techniques Not Used Without Consent */}
          <Card className="glass shadow-elegant border-destructive/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Shield className="h-6 w-6 text-destructive" />
                <CardTitle>10. Techniques We Do Not Use Without Consent</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground leading-relaxed">
                Without consent, CortIQ does <strong>not</strong> use:
              </p>
              <ul className="space-y-2 text-muted-foreground">
                <li>❌ <strong>Analytics or advertising cookies</strong> (CortIQ does not set Google Analytics or Facebook Pixel cookies such as _ga or _fbp)</li>
                <li>❌ <strong>Visitor analytics in Cookieless or Full mode</strong> (sessions, clicks, scroll depth, heatmaps, form interactions)</li>
                <li>❌ <strong>Any storage on your device</strong> for measurement (cookies, localStorage, sessionStorage)</li>
                <li>❌ <strong>Device fingerprinting for identification</strong> (Canvas, WebGL, font detection)</li>
                <li>❌ <strong>Identifiers that last longer than one day</strong> (the IP + User-Agent hash in section 3C changes daily and is deleted once the day has ended)</li>
                <li>❌ <strong>Advertising click IDs</strong> (gclid, fbclid, etc.)</li>
              </ul>
              <div className="bg-destructive/5 p-4 rounded-lg mt-4">
                <p className="text-sm text-muted-foreground">
                  <strong className="text-foreground">Note:</strong> Cookieless operation does not remove the need
                  for consent. Under the ePrivacy Directive, reading or storing information on a device for analytics
                  requires consent, whether or not cookies are used and whether or not the script runs on the site&apos;s
                  own domain. The exception is aggregate measurement (section 3C). A site operator can turn it on; it
                  stores nothing on your device and stops on a refusal or Global Privacy Control. Whether it needs
                  consent is not settled, and the site operator decides.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Contact */}
          <Card className="glass shadow-elegant border-primary/20">
            <CardHeader>
              <div className="flex items-center space-x-3 mb-2">
                <Mail className="h-6 w-6 text-primary" />
                <CardTitle>11. Contact Us</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2 text-muted-foreground">
                <p><strong>Email:</strong> info@expandtalk.se</p>
                <p><strong>Support:</strong> info@expandtalk.se</p>
              </div>
              <Link to="/auth">
                <Button className="bg-gradient-primary hover-scale hover-glow">
                  Start Using the Platform
                </Button>
              </Link>
            </CardContent>
          </Card>

          {/* Comparison */}
          <Card className="bg-gradient-to-br from-primary/5 to-accent/5 border-2 border-primary/20">
            <CardHeader>
              <CardTitle className="text-center">Quick Guide: What Runs When?</CardTitle>
              <CardDescription className="text-center">Summary only — sections 3 to 5C are authoritative.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6">
                <div className="bg-background/80 p-6 rounded-lg">
                  <h4 className="font-bold mb-3">Server-side</h4>
                  <p className="text-sm text-muted-foreground mb-3">No device access; in our assessment not subject to cookie consent</p>
                  <ul className="text-sm space-y-2 text-muted-foreground">
                    <li>• AI crawler &amp; agent measurement</li>
                    <li>• Crawler classification</li>
                    <li>• robots.txt, llms.txt and honeypot hits</li>
                    <li>• Server &amp; edge logs (operations, security)</li>
                    <li className="font-semibold text-foreground">Nothing runs in the browser, no cookies</li>
                    <li className="font-semibold text-foreground">Basis: set by the site operator, typically legitimate interest (Art. 6(1)(f)); right to object applies</li>
                  </ul>
                </div>
                <div className="bg-background/80 p-6 rounded-lg">
                  <h4 className="font-bold mb-3">Aggregate measurement</h4>
                  <p className="text-sm text-muted-foreground mb-3">Only if the site operator turns it on</p>
                  <ul className="text-sm space-y-2 text-muted-foreground">
                    <li>• Page views, entry pages, referrer domains, UTM, device type</li>
                    <li>• Visits, engagement time, form goals (daily totals)</li>
                    <li className="font-semibold text-foreground">Nothing stored on your device; daily hash deleted after the day</li>
                    <li className="font-semibold text-foreground">Stops on analytics refusal or Global Privacy Control</li>
                    <li className="font-semibold text-foreground">Basis: set by the site operator, typically legitimate interest (Art. 6(1)(f)); right to object applies</li>
                  </ul>
                </div>
                <div className="bg-background/80 p-6 rounded-lg">
                  <h4 className="font-bold mb-3">Analytics consent</h4>
                  <p className="text-sm text-muted-foreground mb-3">Cookieless or Full mode</p>
                  <ul className="text-sm space-y-2 text-muted-foreground">
                    <li>• Page views, pages, referrers, AI referrals</li>
                    <li>• Sessions</li>
                    <li>• Clicks, scroll depth, heatmaps</li>
                    <li>• Forms, e-commerce, conversions</li>
                    <li className="font-semibold text-foreground">Basis: consent (Art. 6.1.a)</li>
                  </ul>
                </div>
                <div className="bg-background/80 p-6 rounded-lg">
                  <h4 className="font-bold mb-3">Marketing consent</h4>
                  <p className="text-sm text-muted-foreground mb-3">Full mode only</p>
                  <ul className="text-sm space-y-2 text-muted-foreground">
                    <li>• Ad click IDs (gclid etc.)</li>
                    <li>• Conversion feedback to ad platforms</li>
                    <li className="font-semibold text-foreground">Basis: consent (Art. 6.1.a)</li>
                  </ul>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Back to home */}
        <div className="text-center mt-16">
          <Link to="/">
            <Button variant="outline" size="lg" className="glass">
              Back to Home
            </Button>
          </Link>
        </div>
      </div>
      <PublicFooter />
    </div>
  );
};

export default Privacy;
