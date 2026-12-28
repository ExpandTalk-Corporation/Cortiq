// Each prerendered page is its own file, and none of them loads the Supabase client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { MARKETING_ROUTES } from '../../src/marketing-routes.ts';
import { chunkFiles, pageModules, pagePreloads } from '../../scripts/page-chunks.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('pagePreloads: the page and its imports, without what index.html already loads', () => {
  const manifest = {
    'index.html': { file: 'assets/index.js', imports: ['_shared.js'] },
    '_shared.js': { file: 'assets/shared.js' },
    '_card.js': { file: 'assets/card.js', imports: ['_shared.js'] },
    'src/pages/Pricing.tsx': { file: 'assets/Pricing.js', imports: ['index.html', '_card.js'] },
  };
  assert.deepEqual(pagePreloads(manifest, 'src/pages/Pricing.tsx'), ['assets/Pricing.js', 'assets/card.js']);
  assert.throws(() => chunkFiles(manifest, ['src/pages/Gone.tsx']), /Not a file of its own/);
});

test('every prerendered page is loaded by App.tsx or content/routes.ts under its registered path', () => {
  const app = read('src/App.tsx');
  const texts = read('src/content/routes.ts');
  for (const { path, source } of MARKETING_ROUTES) {
    for (const file of pageModules(source)) assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), file);
    if (source.startsWith('src/pages/')) {
      const name = source.match(/([A-Za-z]+)\.tsx$/)[1];
      assert.ok(app.includes(`prerenderedPage("${path}", async () => (await import("./pages/${name}")).default)`), `App.tsx: ${path}`);
    } else {
      assert.ok(texts.includes(`'${source}':`), `content/routes.ts: ${source}`);
    }
  }
});

test('the browser entry never imports all content pages or the Supabase client', () => {
  for (const file of ['src/App.tsx', 'src/main.tsx', 'src/content/routes.ts', 'src/hooks/useAuth.tsx', 'src/pages/Pricing.tsx']) {
    const statics = [...read(file).matchAll(/^import (?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.deepEqual(statics.filter((s) => /supabase|content\/pages|\/pages$/.test(s)), [], file);
  }
  assert.match(read('scripts/prerender.mjs'), /GoTrueClient/, 'the build checks the finished files too');
});
