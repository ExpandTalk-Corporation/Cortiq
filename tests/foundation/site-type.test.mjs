// Site-wide type: three self-hosted faces, tokens on :root, no font CDN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const css = read('src/index.css');

const FACES = [
  { family: 'Rethink Sans', file: 'rethink-sans' },
  { family: 'IBM Plex Sans', file: 'ibm-plex-sans' },
  { family: 'JetBrains Mono', file: 'jetbrains-mono' },
];

test('every face is self-hosted in latin and latin-ext with swap', () => {
  for (const { family, file } of FACES) {
    for (const subset of ['latin', 'latin-ext']) {
      assert.ok(existsSync(new URL(`public/fonts/${file}-${subset}.woff2`, root)), `${file}-${subset}.woff2 missing`);
      const re = new RegExp(`font-family: '${family}';[^}]*font-display: swap;[^}]*url\\('/fonts/${file}-${subset}\\.woff2'\\)[^}]*unicode-range: U\\+${subset === 'latin' ? '0000-00FF' : '0100-02BA'}`);
      assert.match(css, re, `${family} ${subset} @font-face`);
    }
  }
});

test('OFL licence ships next to the new faces', () => {
  for (const f of ['OFL-rethink-sans.txt', 'OFL-ibm-plex-sans.txt']) {
    assert.match(read(`public/fonts/${f}`), /SIL OPEN FONT LICENSE/i);
  }
});

test('metric-matched fallbacks exist for the display and body faces', () => {
  for (const name of ['Rethink Sans Fallback', 'IBM Plex Sans Fallback']) {
    const re = new RegExp(`font-family: '${name}';[^}]*src: local\\('Arial'\\)[^}]*size-adjust: [\\d.]+%;[^}]*ascent-override: [\\d.]+%;[^}]*descent-override: [\\d.]+%;[^}]*line-gap-override: [\\d.]+%`);
    assert.match(css, re, name);
  }
});

test('tokens on :root and body uses the body face', () => {
  assert.match(css, /--font-display: 'Rethink Sans', 'Rethink Sans Fallback', ui-sans-serif, sans-serif;/);
  assert.match(css, /--font-body: 'IBM Plex Sans', 'IBM Plex Sans Fallback', ui-sans-serif, sans-serif;/);
  assert.match(css, /--font-mono: 'JetBrains Mono'/);
  assert.match(css, /body \{[^}]*font-family: var\(--font-body\);[^}]*font-synthesis: none;/);
  assert.match(css, /h1,\s*h2,\s*h3 \{[^}]*font-family: var\(--font-display\);/);
  const tw = read('tailwind.config.ts');
  assert.match(tw, /display: 'var\(--font-display\)'/);
  assert.match(tw, /sans: 'var\(--font-body\)'/);
  assert.match(tw, /mono: 'var\(--font-mono\)'/);
});

test('tables and data figures use tabular numbers', () => {
  assert.match(css, /table,\s*\.tabular \{[^}]*font-variant-numeric: tabular-nums;/);
});

test('no font CDN anywhere in the shell', () => {
  for (const f of ['index.html', 'src/index.css']) {
    assert.doesNotMatch(read(f), /fonts\.googleapis|fonts\.gstatic|api\.fontshare|use\.typekit/);
  }
});
