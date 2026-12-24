// Runs axe-core (WCAG 2.0–2.2 A and AA) on every prerendered page in dist/, plus sign-in and the
// 404 page, in a desktop and a phone viewport. Exit code 1 on any violation or page that fails to load.
//   npm run build && npm run test:a11y [-- <dist folder>]
// Uses the installed Chrome (or Edge); set CHROME_PATH for another Chromium.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { distFromArgs, serveDist, siteFiles } from './dist-site.mjs';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
const VIEWPORTS = [{ width: 1350, height: 900 }, { width: 390, height: 844 }];
const WORKERS = 4;

const dist = distFromArgs();
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const pages = siteFiles(dist).filter((f) => f.endsWith('/index.html')).map((f) => f.slice(0, -'index.html'.length));
pages.push('/auth', '/this-page-does-not-exist');

async function launch() {
  if (process.env.CHROME_PATH) return chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return chromium.launch({ channel: 'msedge' });
  }
}

const site = await serveDist(dist);
const browser = await launch();
const jobs = VIEWPORTS.flatMap((viewport) => pages.map((page) => ({ viewport, page })));
const total = jobs.length;
const violations = new Map();
const errors = [];
let failed = 0;

async function scan({ viewport, page: url }) {
  // bypassCSP: axe is injected as an inline script, which the site policy blocks.
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', bypassCSP: true });
  try {
    const page = await context.newPage();
    // An uncaught error, such as a failed hydration, fails the run like a violation does.
    // /api-docs/ loads Swagger UI from a CDN, which this test blocks, so its error is expected here.
    if (url !== '/api-docs/') page.on('pageerror', (e) => errors.push(`${url} [${viewport.width}] page error: ${e.message.slice(0, 160)}`));
    // Only the built site is tested: nothing is sent to Supabase or any other host.
    await page.route('**/*', (r) => (r.request().url().startsWith(site.origin) ? r.continue() : r.abort()));
    await page.goto(site.origin + url, { waitUntil: 'load', timeout: 30_000 });
    // Hydration and client-only widgets (the cookie banner) render after load.
    await page.waitForTimeout(1200);
    await page.evaluate(axeSource);
    const result = await page.evaluate((tags) => globalThis.axe.run(document, { runOnly: tags }), TAGS);
    if (result.passes.length === 0) throw new Error('axe checked nothing');
    for (const v of result.violations) {
      const entry = violations.get(v.id) ?? { ...v, nodes: [] };
      entry.nodes.push(...v.nodes.map((n) => ({ url, width: viewport.width, target: n.target.join(' '), html: n.html, why: n.any[0]?.message ?? n.all[0]?.message ?? '' })));
      violations.set(v.id, entry);
    }
  } catch (err) {
    failed++;
    errors.push(`${url} [${viewport.width}] ${err.message.split('\n')[0]}`);
  } finally {
    await context.close();
  }
}

await Promise.all(Array.from({ length: WORKERS }, async () => {
  while (jobs.length) await scan(jobs.shift());
}));
await browser.close();
site.close();

console.log(`axe-core: ${pages.length} pages, ${total - failed} of ${total} scans done, ${violations.size} rules violated.`);
for (const { id, impact, help, helpUrl, nodes } of violations.values()) {
  console.log(`\n${id} (${impact}): ${help}\n  ${helpUrl}\n  ${nodes.length} elements on ${new Set(nodes.map((n) => n.url)).size} pages`);
  for (const n of nodes.slice(0, 10)) console.log(`  ${n.url} [${n.width}] ${n.target}\n    ${n.html.slice(0, 160)}\n    ${n.why}`);
  if (nodes.length > 10) console.log(`  … and ${nodes.length - 10} more`);
}
for (const e of errors) console.log(`Not scanned: ${e}`);
process.exit(violations.size || errors.length ? 1 : 0);
