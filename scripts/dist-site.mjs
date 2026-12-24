// The built site (dist/) as Apache serves it: shared by scripts/a11y-check.mjs, scripts/link-check.mjs
// and tests/foundation/spa-fallback.test.mjs, so all of them use the client routes in .htaccess.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultDist = fileURLToPath(new URL('../dist/', import.meta.url));

/** Matches URL paths that get the SPA with status 200, from the one fallback rule in an .htaccess. */
export function spaFallback(htaccess) {
  const rules = [...htaccess.matchAll(/^\s*RewriteRule\s+(\S+)\s+\/index\.html\s+\[([^\]]*)\]/gm)];
  if (rules.length !== 1) throw new Error(`Expected one SPA fallback rule in .htaccess, found ${rules.length}`);
  const [, pattern, flags] = rules[0];
  const re = new RegExp(pattern, flags.split(',').includes('NC') ? 'i' : '');
  // Apache matches per-directory rules without the leading slash.
  return (pathname) => re.test(pathname.replace(/^\//, ''));
}

/** Path of the built site from the command line (default dist/), checked. */
export function distFromArgs(argv = process.argv) {
  const dist = path.resolve(argv.slice(2).find((a) => !a.startsWith('--')) ?? defaultDist);
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error(`No built site in ${dist}. Run "npm run build" first.`);
    process.exit(2);
  }
  return dist;
}

/** Every file in dist as a URL path, without the SSR bundle and the pinned tracker versions. */
export function siteFiles(dist, dir = dist) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (!e.isDirectory()) return [`/${path.relative(dist, full).replaceAll('\\', '/')}`];
    return dir === dist && ['server', 'v'].includes(e.name) ? [] : siteFiles(dist, full);
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain',
};

/** Serves dist on a free local port with the same statuses as Apache: files, client routes, else 404.html. */
export async function serveDist(dir) {
  const dist = path.resolve(dir);
  const isClientRoute = spaFallback(fs.readFileSync(path.join(dist, '.htaccess'), 'utf8'));
  const isFile = (f) => fs.existsSync(f) && fs.statSync(f).isFile();
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    let file = path.join(dist, pathname);
    if (!isFile(file)) file = path.join(file, 'index.html');
    let status = 200;
    if (!file.startsWith(dist + path.sep) || !isFile(file)) {
      status = isClientRoute(pathname) ? 200 : 404;
      file = path.join(dist, status === 200 ? 'index.html' : '404.html');
    }
    res.writeHead(status, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
