// GEO audit building blocks used by supabase/functions/geo-analyze.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_BOT_REGISTRY, ROBOTS_TXT_ONLY_TOKENS } from '../../supabase/functions/_shared/ai-bot-registry.ts';
import { scorePassage, extractBlocks, analyzeCitability } from '../../supabase/functions/_shared/geo/citability.ts';
import { parseRobots, AI_CRAWLERS, CITATION_CRAWLERS, KEY_CRAWLERS, crawlerCategory, checkLlmsTxt, checkRendering, checkHeadingOrder, checkControlNames } from '../../supabase/functions/_shared/geo/site-checks.ts';

test('robots.txt: path disallows are normal, root disallow blocks, specific group beats *', () => {
  const access = parseRobots([
    'User-agent: *',
    'Disallow: /dashboard',
    '',
    'User-agent: GPTBot',
    'User-agent: CCBot',
    'Disallow: /',
    '',
    'User-agent: ClaudeBot',
    'Disallow: /',
    'Allow: /',
  ].join('\n'));
  assert.equal(access.PerplexityBot, 'allowed');
  assert.equal(access.GPTBot, 'blocked');
  assert.equal(access.CCBot, 'blocked');
  assert.equal(access.ClaudeBot, 'allowed');
});

test('robots.txt: a global Disallow: / blocks bots without their own group', () => {
  const access = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n');
  assert.equal(access.Bytespider, 'blocked');
  assert.equal(access['OAI-SearchBot'], 'allowed');
});

test('robots.txt (RFC 9309): groups naming the same agent are merged', () => {
  const access = parseRobots('User-agent: GPTBot\nAllow: /blog\n\nUser-agent: *\nAllow: /\n\nUser-agent: gptbot\nDisallow: /\n');
  assert.equal(access.GPTBot, 'blocked');
  assert.equal(access.ClaudeBot, 'allowed');
});

test('robots.txt (RFC 9309): wildcard root rules and longest match', () => {
  assert.equal(parseRobots('User-agent: *\nDisallow: /*\n').PerplexityBot, 'blocked');
  assert.equal(parseRobots('User-agent: *\nDisallow: *\n').PerplexityBot, 'blocked');
  // Only the home page is disallowed: the site is still readable.
  assert.equal(parseRobots('User-agent: *\nDisallow: /$\n').PerplexityBot, 'allowed');
  // A longer Allow beats the shorter Disallow; equal length goes to Allow.
  assert.equal(parseRobots('User-agent: GPTBot\nDisallow: /\nAllow: /*\n').GPTBot, 'allowed');
  assert.equal(parseRobots('User-agent: GPTBot\nAllow: /\nDisallow: /*\n').GPTBot, 'blocked');
  // An empty Disallow carries no rule; Sitemap lines do not end a group.
  assert.equal(parseRobots('User-agent: CCBot\nSitemap: https://x.se/s.xml\nUser-agent: GPTBot\nDisallow: /\n').CCBot, 'blocked');
  assert.equal(parseRobots('User-agent: *\nDisallow:\n').GPTBot, 'allowed');
});

test('robots.txt: a bot with its own group ignores *, even when its group is empty of root rules', () => {
  const access = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: Claude-SearchBot\nDisallow: /private\n');
  assert.equal(access['Claude-SearchBot'], 'allowed');
  assert.equal(access.ClaudeBot, 'blocked');
});

test('robots tokens come from the registry and the robots-only tokens, never a separate list', () => {
  const names = new Set(AI_BOT_REGISTRY.map((b) => b.name));
  for (const t of AI_CRAWLERS) assert.ok(names.has(t) || t in ROBOTS_TXT_ONLY_TOKENS, t);
  for (const t of Object.keys(ROBOTS_TXT_ONLY_TOKENS)) assert.ok(AI_CRAWLERS.includes(t), t);
  for (const t of KEY_CRAWLERS) assert.ok(AI_CRAWLERS.includes(t), t);
  // Scored crawlers are citation or agentic bots in the registry, never training crawlers.
  for (const t of CITATION_CRAWLERS) assert.notEqual(crawlerCategory(t), 'training', t);
  assert.ok(CITATION_CRAWLERS.includes('OAI-SearchBot') && CITATION_CRAWLERS.includes('PerplexityBot'));
  assert.ok(!CITATION_CRAWLERS.includes('GPTBot') && !CITATION_CRAWLERS.includes('Google-Extended'));
});

test('llms.txt structure check follows llmstxt.org', () => {
  const good = checkLlmsTxt('# CortIQ\n\n> Analytics for AI traffic.\n\n## Docs\n- [Getting started](https://cortiq.se/docs/)\n', true);
  assert.deepEqual(good.issues, []);
  const bare = checkLlmsTxt('CortIQ analytics https://cortiq.se', false);
  assert.ok(bare.issues.length >= 3);
  assert.equal(checkLlmsTxt(null, false).present, false);
});

test('rendering check flags an empty SPA shell', () => {
  assert.equal(checkRendering('<html><body><div id="root"></div><script src="/a.js"></script></body></html>').verdict, 'javascript-only');
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  assert.equal(checkRendering(`<html><body><main><p>${words}</p></main></body></html>`).verdict, 'server-rendered');
});

test('citability: a self-contained, fact-rich answer passage beats vague text', () => {
  const strong = 'Agentic fetch is a request an AI assistant makes on behalf of a user. According to Cloudflare Radar, ' +
    'AI crawlers made 4.2% of HTML requests in 2025. For example, ChatGPT-User fetches a product page when a customer ' +
    'asks about it, and CortIQ records the visit with the page path and the assistant name. Training crawlers such as ' +
    'GPTBot behave differently: they collect content for model training and send no visitors back.';
  const weak = 'We think this is really great and they will like it a lot, and it helps them with that thing they do every day.';
  assert.ok(scorePassage(strong, 'What is an agentic fetch?').total > scorePassage(weak).total + 25);
});

test('citability: blocks are grouped under headings and nav/footer text is ignored', () => {
  const para = 'CortIQ classifies AI traffic into training crawlers, agentic fetches and citation crawlers for every site it measures.';
  const html = `<nav><p>${para} nav</p></nav><h2>How it works</h2>${`<p>${para}</p>`.repeat(4)}<footer><p>${para}</p></footer>`;
  const blocks = extractBlocks(html);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].heading, 'How it works');
  const page = analyzeCitability(html);
  assert.equal(page.passages, 1);
  assert.ok(page.score > 0 && page.score <= 100);
});

test('heading order: a jump down is a skip, going back up is not', () => {
  const skips = checkHeadingOrder('<h1>A</h1><h2>B</h2><h4 class="x">Deep <em>one</em></h4><h2>C</h2><h3>D</h3>');
  assert.deepEqual(skips, [{ from: 2, to: 4, text: 'Deep one' }]);
  assert.deepEqual(checkHeadingOrder('<h1>A</h1><h3>B</h3>'), [{ from: 1, to: 3, text: 'B' }]);
  assert.deepEqual(checkHeadingOrder('<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2>'), []);
  // Headings inside templates and scripts are not part of the page.
  assert.deepEqual(checkHeadingOrder('<h1>A</h1><template><h4>x</h4></template><h2>B</h2>'), []);
});

test('control names: icon-only buttons and links without a name are counted', () => {
  const html = [
    '<button><svg viewBox="0 0 1 1"><path d="M0"/></svg></button>',            // unnamed
    '<button aria-label="Close"><svg><path/></svg></button>',                    // aria-label
    '<button><svg><title>Menu</title><path/></svg></button>',                     // svg title
    '<button>Save</button>',
    '<button hidden></button>',                                                   // not rendered
    '<a href="/x"><img src="a.png"></a>',                                         // unnamed link
    '<a href="/y"><img src="b.png" alt="Home"></a>',
    '<a name="anchor"></a>',                                                      // no href: not a link
    '<a href="/z" title="Profile"><i class="icon"></i></a>',
    '<script>document.write("<button></button>")</script>',
  ].join('');
  assert.deepEqual(checkControlNames(html), { buttons: 1, links: 1, examples: ['<button>', '<a href="/x">'] });
  assert.deepEqual(checkControlNames('<button>&nbsp;</button>'), { buttons: 1, links: 0, examples: ['<button>'] });
});
