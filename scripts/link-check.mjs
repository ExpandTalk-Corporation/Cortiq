// Checks every link and asset in the HTML in dist/. Exit code 1 on a broken internal link, a missing
// anchor or an internal link that needs a redirect. External links are only warnings: other sites
// block bots and go down. Skip them with --internal.
//   npm run build && npm run test:links [-- <dist folder>] [-- --internal]
import fs from 'node:fs';
import path from 'node:path';
import { distFromArgs, siteFiles, spaFallback } from './dist-site.mjs';

const SITE = 'https://cortiq.se';
const dist = distFromArgs();
const files = new Set(siteFiles(dist));
const isClientRoute = spaFallback(fs.readFileSync(path.join(dist, '.htaccess'), 'utf8'));
const pages = [...files].filter((f) => f.endsWith('.html'));
const html = new Map(pages.map((f) => [f, fs.readFileSync(path.join(dist, f), 'utf8')]));
const ids = new Map([...html].map(([f, text]) => [f, new Set([...text.matchAll(/\s(?:id|name)="([^"]+)"/g)].map((m) => m[1]))]));

const problems = new Map();
const external = new Map();
const add = (map, key, from) => map.set(key, (map.get(key) ?? new Set()).add(from));
let checked = 0;

for (const [file, text] of html) {
  const base = SITE + file.replace(/index\.html$/, '');
  // Scripts hold strings that look like markup; only their src attribute is a link.
  const markup = text.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1</script>').replace(/<!--[\s\S]*?-->/g, '');
  for (const [, raw] of markup.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    const link = raw.replaceAll('&amp;', '&');
    if (/^(mailto|tel|data|blob):/.test(link)) continue;
    let url;
    try {
      url = new URL(link, base);
    } catch {
      add(problems, `invalid URL: ${link}`, file);
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) { add(problems, `unexpected link: ${link}`, file); continue; }
    if (url.hostname.replace(/^www\./, '') !== 'cortiq.se') {
      add(external, url.origin + url.pathname + url.search, file);
      continue;
    }
    checked++;
    const pathname = decodeURIComponent(url.pathname);
    const target = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
    if (!files.has(target)) {
      if (files.has(`${pathname}/index.html`)) add(problems, `redirect, add the trailing slash: ${pathname}`, file);
      // Pinned tracker versions are left out of the file list, so look on disk; the rest is a client route or broken.
      else if (!(pathname.startsWith('/v/') && fs.existsSync(path.join(dist, pathname))) && !isClientRoute(pathname)) add(problems, `broken link: ${pathname}`, file);
      continue;
    }
    const anchor = decodeURIComponent(url.hash.slice(1));
    if (anchor && ids.has(target) && !ids.get(target).has(anchor)) add(problems, `missing anchor: ${pathname}#${anchor}`, file);
  }
}

const list = (from) => [...from].slice(0, 3).join(', ') + (from.size > 3 ? ` and ${from.size - 3} more` : '');
console.log(`${pages.length} HTML files, ${checked} internal links, ${problems.size} problems.`);
for (const [what, from] of problems) console.log(`  ${what}  <- ${list(from)}`);

if (!process.argv.includes('--internal')) {
  const urls = [...external.keys()];
  const total = urls.length;
  const warnings = [];
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (urls.length) {
      const url = urls.shift();
      let result;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; link-check)' } });
        await res.body?.cancel();
        if (!res.ok) result = res.status;
      } catch (err) {
        result = err.cause?.code ?? err.name;
      }
      if (result) warnings.push(`${result} ${url}  <- ${list(external.get(url))}`);
    }
  }));
  console.log(`${total} external links, ${warnings.length} warnings (not an error).`);
  for (const w of warnings.sort()) console.log(`  ${process.env.GITHUB_ACTIONS ? '::warning::' : ''}${w}`);
}
process.exit(problems.size ? 1 : 0);
