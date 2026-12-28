import { createElement, type ComponentType } from 'react';
import { MARKETING_ROUTES } from '@/marketing-routes';
import { prerenderedPage } from '@/lib/prerenderedPage';
import type { ContentPageData } from './types';

// Which file holds the text of each content page, by the `source` of its route. entry-server.tsx reads ./pages instead,
// which has them all; the browser must not import that file.
const TEXTS: Record<string, () => Promise<ContentPageData[]>> = {
  'src/content/docs.ts': async () => (await import('./docs')).DOCS_PAGES,
  'src/content/company.ts': async () => (await import('./company')).COMPANY_PAGES,
  'src/content/glossary.ts': async () => [(await import('./glossary')).GLOSSARY],
  'src/content/guides.ts': async () => (await import('./guides')).GUIDE_PAGES,
  'src/content/legal.ts': async () => [(await import('./legal')).TERMS],
  'DPA.md': async () => [(await import('./dpa')).DPA],
  'src/content/privacy.ts': async () => [(await import('./privacy')).PRIVACY],
  'src/content/privacy-sv.ts': async () => [(await import('./privacy-sv')).PRIVACY_SV],
};

export const CONTENT_ROUTES: { path: string; Page: ComponentType }[] = MARKETING_ROUTES
  .filter((route) => route.source in TEXTS)
  .map(({ path, source }) => ({
    path,
    Page: prerenderedPage(path, async () => {
      const [{ default: ContentPage }, pages] = await Promise.all([import('@/components/ContentPage'), TEXTS[source]()]);
      const page = pages.find((p) => p.path === path);
      if (!page) throw new Error(`No content for ${path} in ${source}`);
      return () => createElement(ContentPage, { page });
    }),
  }));
