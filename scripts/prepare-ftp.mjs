import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const server = path.join(dist, 'server');

// Pinned (SRI) installs need every version directory and its CORS header, not just the latest.
const { latest, versions } = JSON.parse(fs.readFileSync(path.join(root, 'src', 'lib', 'sri-manifest.json'), 'utf8'));
const pinned = Object.entries(versions).flatMap(([v, { files }]) => Object.keys(files).map(f => `v/${v}/${f}`));
// Snippets with a fixed banner language load consent-banner.<lang>.js (scripts/banner-languages.mjs).
const bannerLangs = Object.keys(versions[latest].files).filter(f => /^consent-banner\.[a-z]{2}\.js$/.test(f));
for (const file of ['index.html', '404.html', '.htaccess', 'cortiq.js', 'consent-banner.min.js', ...bannerLangs, 'assets', 'v/.htaccess', ...pinned]) {
  if (!fs.existsSync(path.join(dist, file))) throw new Error(`Missing FTP artifact: ${file}`);
}
// Only remove the generated SSR bundle after prerendering succeeds.
if (path.dirname(server) !== dist || fs.lstatSync(dist).isSymbolicLink() ||
    (fs.existsSync(server) && fs.lstatSync(server).isSymbolicLink())) {
  throw new Error('Refusing to clean an unexpected build path');
}
fs.rmSync(server, { recursive: true, force: true });
fs.rmSync(path.join(dist, '.vite'), { recursive: true, force: true }); // build manifest, only used while prerendering
console.log('FTP ready: upload the contents of dist, including .htaccess, to the domain web root.');
