// Which files a prerendered page needs, from the Vite manifest. Used by scripts/prerender.mjs.

/** The manifest keys of a page: its own module, plus ContentPage for pages that are data. */
export function pageModules(source) {
  if (source === 'DPA.md') return ['src/components/ContentPage.tsx', 'src/content/dpa.ts'];
  return source.startsWith('src/content/') ? ['src/components/ContentPage.tsx', source] : [source];
}

/** Every .js file loaded by these modules, static imports included. */
export function chunkFiles(manifest, modules) {
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    if (!manifest[key]) throw new Error(`Not a file of its own in the build: ${key}`);
    seen.add(key);
    (manifest[key].imports ?? []).forEach(visit);
  };
  modules.forEach(visit);
  return [...seen].map((key) => manifest[key].file);
}

/** Files the page needs besides those index.html already loads. */
export function pagePreloads(manifest, source) {
  const entry = new Set(chunkFiles(manifest, ['index.html']));
  return chunkFiles(manifest, pageModules(source)).filter((file) => !entry.has(file));
}
