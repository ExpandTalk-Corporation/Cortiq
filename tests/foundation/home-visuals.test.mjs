// Homepage visuals: sample data stays illustrative and consistent, colours stay readable,
// and every component that shows sample numbers says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CATEGORY_COLORS } from '../../src/components/home/categoryColors.ts';
import { HERO_DAYS, HERO_HUMAN_VISITS, HERO_TOP_BOTS } from '../../src/data/homeSample.ts';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const HOME = 'src/components/home/';
const homeFiles = () => readdirSync(new URL(HOME, root)).filter((f) => /\.tsx?$/.test(f)).map((f) => HOME + f);

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('category colours reach WCAG AA (4.5:1) on white', () => {
  for (const [category, c] of Object.entries(CATEGORY_COLORS)) {
    const ratio = 1.05 / (luminance(c.hex) + 0.05);
    assert.ok(ratio >= 4.5, `${category} ${c.hex} contrast ${ratio.toFixed(2)}`);
  }
  assert.deepEqual(Object.keys(CATEGORY_COLORS).sort(), ['agentic', 'citation', 'training']);
});

test('sample numbers are positive integers and top bots fit inside their category totals', () => {
  assert.equal(HERO_DAYS.length, 14);
  for (const day of HERO_DAYS) for (const v of Object.values(day)) assert.ok(Number.isInteger(v) && v > 0);
  assert.ok(Number.isInteger(HERO_HUMAN_VISITS) && HERO_HUMAN_VISITS > 0);
  const totals = {};
  for (const day of HERO_DAYS) for (const [c, v] of Object.entries(day)) totals[c] = (totals[c] ?? 0) + v;
  const used = {};
  for (const b of HERO_TOP_BOTS) used[b.category] = (used[b.category] ?? 0) + b.visits;
  for (const [c, v] of Object.entries(used)) assert.ok(v <= totals[c], `${c}: top bots ${v} > total ${totals[c]}`);
});

test('every homepage component that uses sample data shows the Example data label', () => {
  assert.match(read(HOME + 'BrowserFrame.tsx'), /EXAMPLE_LABEL = "Example data"/);
  for (const file of homeFiles()) {
    const src = read(file);
    if (!src.includes('@/data/homeSample')) continue;
    assert.ok(/<BrowserFrame|<ExampleTag/.test(src), `${file} uses sample data without the Example data label`);
  }
});

test('sample data names no bots (names come from the registry)', () => {
  assert.doesNotMatch(read('src/data/homeSample.ts'), /[A-Za-z]Bot\b|-User\b/);
});

// Jurist-reviewed and sourced statements. They may move (e.g. into <details>), never change.
// 2026-11-20: the TollBit source moved to the AI traffic footnote and "CortIQ already records which country…"
// moved to Routing per country; both unchanged. The rest of the routing copy is not jurist-reviewed yet, so it
// is not listed here; 2026-11-21: the routing intro was condensed and jurist-reviewed again (the old intro's
// "logged … do not stop data yet" sentence stays word for word); home-routing.test.mjs ties its status column to the engine and bans compliance claims.
const REVIEWED = [
  "Today CortIQ applies the same opt-in default in every market and shows you, per country, how many requests are refused or still wait for consent, and what the draft rules would allow.",
  "Market rules are logged against real traffic and do not stop data yet.",
  "Applied now for purposes you turn Off, and for marketing data, aggregate counts and server-side requests when GPC is present (listed below). Opt-in and market rules are logged only, not yet applied.",
  "It does not change what is collected today.",
  "Storing information on the visitor's device, or gaining access to information already there, needs consent unless it is strictly necessary to transmit a communication or to provide a service the visitor explicitly asked for. Regulators generally do not treat analytics for the site owner as strictly necessary, so CortIQ's browser tracking waits for consent (EDPB Guidelines 2/2023). National laws implement the rule and differ in detail.",
  "Server-side request data (truncated IP, user agent, path) is still personal data. Legitimate interest can support measuring bots and protecting the site when the site owner's balancing test shows the processing is proportionate and minimal.",
  "Server-side adapters truncate IPs on your server and send only bot-like requests. Truncated IPs are cleared after 30 days and records follow the site's retention (default 365 days). EU-hosted.",
  "No cookies, no device fingerprint, no cross-visit profile. A per-tab session ID in sessionStorage after analytics consent.",
  "Adds a salted device hash for a visitor profile and, with marketing consent, ad click IDs. Starts only after analytics consent.",
  "Daily counts of page views, visits and sources. Nothing is stored on the device and no identifier is set. Designed to not require consent, but regulators may treat the script's request as access under ePrivacy Art. 5(3). Whether you need consent where you operate is your assessment.",
  "the site owner confirms a checklist of what the privacy policy must cover. The confirmation is logged with its version and asked again when the checklist changes.",
  "CortIQ already records which country each consent was given from.",
  "CortIQ gives you the tools. The site operator makes the final legal assessment.",
  "Source: TollBit, State of the Bots H1 2026, median European publisher site on its network (North America: 1 in 93). Self-identified bots only.",
  "AI bots (excluding Googlebot) made up 4.2% of HTML requests in 2025 (Cloudflare Radar 2025 Year in Review), and training accounts for nearly 80% of AI crawling (Cloudflare, The crawl-to-click gap).",
  "gclid, fbclid, msclkid, ttclid and li_fat_id are kept only with marketing consent.",
  "Only visits with marketing consent are uploaded.",
  "The file is read in your browser and never uploaded.",
];

test('the homepage keeps every reviewed statement word for word', () => {
  const all = homeFiles().map(read).join('\n').replace(/\s+/g, ' ');
  for (const s of REVIEWED) assert.ok(all.includes(s), `missing or changed: ${s.slice(0, 70)}…`);
});

test('Index.tsx only composes sections', () => {
  const src = read('src/pages/Index.tsx');
  assert.ok(src.split('\n').length < 60, 'Index.tsx should stay a thin composition');
  assert.doesNotMatch(src, /LEGAL_BASES|BANNER_POINTS|<section/);
});

test('tool previews cannot be focused or read out (they are pictures of the tools)', () => {
  const src = read(HOME + 'ToolsSection.tsx');
  const previews = src.match(/<ToolPreview\b/g) ?? [];
  assert.equal(previews.length, 2, 'both tools use ToolPreview');
  assert.match(src, /inert: ""/);
  assert.match(src, /aria-hidden="true"/);
});

test('the banner example is the real banner in a sandbox without same-origin access', () => {
  const src = read(HOME + 'ConsentSection.tsx');
  assert.match(src, /src=\{`\/banner-demo\/index\.html\?lang=\$\{lang\}`\}/);
  assert.match(src, /sandbox="allow-scripts"/);
  assert.doesNotMatch(src, /allow-same-origin/);
});

// 2026-11-21: the "1 in 33" figure moved from the hero to the top of the AI traffic section, with its reference.
test('the TollBit figure links to its full source in the AI traffic section', () => {
  const hero = read(HOME + 'HeroSection.tsx');
  const ai = read(HOME + 'AiTrafficSection.tsx');
  assert.doesNotMatch(hero, /every 33 human visits/, 'the figure lives in AiTrafficSection');
  assert.match(ai, /one AI bot visit for every 33 human visits/);
  assert.match(ai, /href=\{`#\$\{AI_TRAFFIC_SOURCE_ID\}`\}/);
  assert.match(ai, />\s*TollBit, H1 2026\s*<\/a>/);
  assert.match(ai, /export const AI_TRAFFIC_SOURCE_ID = "ai-traffic-source"/);
  assert.match(ai, /<p id=\{AI_TRAFFIC_SOURCE_ID\}[^>]*>\s*Source: TollBit, State of the Bots H1 2026, median European publisher site on its network \(North America: 1 in 93\)\. Self-identified bots only\./);
});

test('the hero has no card row; beta sits in the trust row; it fills the first screen', () => {
  const hero = read(HOME + 'HeroSection.tsx');
  assert.doesNotMatch(hero, /HERO_QUESTIONS|<Badge/);
  assert.doesNotMatch(read(HOME + 'copy.ts'), /HERO_QUESTIONS/);
  assert.match(hero, /<li[^>]*>[\s\S]{0,200}Free during beta<\/li>/);
  assert.match(hero, /min-h-\[calc\(100svh-4rem\)\]/);
  assert.match(hero, /<h1 className="[^"]*font-display[^"]*xl:text-\[4rem\]/);
  // anchors stay on the sections for nav and external links
  assert.match(read(HOME + 'AiTrafficSection.tsx'), /<section id=\{AI_TRAFFIC_ID\}/);
  assert.match(read(HOME + 'AttributionSection.tsx'), /<section id=\{CONVERSIONS_ID\}/);
  assert.match(read(HOME + 'ConsentSection.tsx'), /<section id=\{CONSENT_ID\}/);
});

test('reviewed legal text sits in details, measurement modes keep their full text', () => {
  assert.match(read(HOME + 'LegalSection.tsx'), /<Faq\b/);
  assert.match(read(HOME + 'ModesSection.tsx'), /<details\b[\s\S]*\{m\.text\}/);
});

test('section heads use the display face at ~52 px', () => {
  for (const f of ['SectionHeader.tsx', 'ClosingCta.tsx']) {
    assert.match(read(HOME + f), /<h2 className="[^"]*md:text-\[3\.25rem\][^"]*font-display/, f);
  }
});

test('AI traffic figures are set in mono at display size (data is always mono)', () => {
  const ai = read(HOME + 'AiTrafficSection.tsx');
  assert.match(ai, /<div className="[^"]*font-mono[^"]*text-5xl[^"]*tabular[^"]*">\{r\.value\}<\/div>/);
});

test('measurement modes live inside the consent section', () => {
  assert.match(read(HOME + 'ConsentSection.tsx'), /<MeasurementModes \/>/);
  assert.doesNotMatch(read(HOME + 'ModesSection.tsx'), /<section/);
  assert.doesNotMatch(read('src/pages/Index.tsx'), /ModesSection/);
});

test('rules, markets and legal share one section; every panel stays in the HTML', () => {
  const src = read(HOME + 'RulesMarketsSection.tsx');
  assert.match(src, /<section id=\{ROUTING_ID\}/);
  for (const v of ['engine', 'markets', 'legal']) assert.match(src, new RegExp(`<TabsContent value="${v}" forceMount`));
  assert.match(src, /data-\[state=inactive\]:hidden/);
  assert.match(src, /<LegalPanel onShowRouting=/);
  for (const f of ['RoutingSection.tsx', 'LegalSection.tsx']) assert.doesNotMatch(read(HOME + f), /<section/, f);
});

test('the routing link in Legal moves keyboard focus to the engine tab, not to <body>', () => {
  const src = read(HOME + 'RulesMarketsSection.tsx');
  assert.match(src, /<TabsTrigger ref=\{engineTab\} value="engine">/);
  assert.match(src, /engineTab\.current\?\.focus\(\{ preventScroll: true \}\)/);
});
