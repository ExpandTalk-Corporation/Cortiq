import { lazy, Suspense, useState, type ComponentType } from "react";

// Each prerendered page is its own file. src/main.tsx loads the file of the page in the address before it hydrates, so
// the first render is synchronous and matches the HTML; pages reached by a link load on demand.
const loaders = new Map<string, () => Promise<void>>();

export const PageLoading = () => (
  <div className="flex min-h-screen items-center justify-center text-muted-foreground" role="status">Loading…</div>
);

export function prerenderedPage(path: string, load: () => Promise<ComponentType>): ComponentType {
  let loaded: ComponentType | undefined;
  let pending: Promise<void> | undefined;
  const preload = () => (pending ??= load().then(
    (page) => { loaded = page; },
    (error) => { pending = undefined; throw error; },
  ));
  loaders.set(path, preload);
  const OnDemand = lazy(async () => {
    await preload();
    return { default: loaded! };
  });
  return function PrerenderedPage() {
    // Decided once per mount: switching from the lazy to the loaded component later would remount the page.
    const [Page] = useState<ComponentType | undefined>(() => loaded);
    return Page ? <Page /> : <Suspense fallback={<PageLoading />}><OnDemand /></Suspense>;
  };
}

/** Loads the file of a prerendered page ("/pricing/"). Resolves at once for any other address. */
export const preloadPage = (path: string): Promise<void> => loaders.get(path)?.() ?? Promise.resolve();
