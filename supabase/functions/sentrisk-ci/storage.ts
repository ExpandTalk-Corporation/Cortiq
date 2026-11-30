// SentriSK storage for CortIQ's marketing pages. They live in src/marketing-routes.ts (code, not a
// table), so the table is the generated PAGES list and writes are queue-only: every SentriSK
// suggestion becomes a sentrisk_proposals row that a human applies to marketing-routes.ts.
import { createTableStorage } from './vendor/site-adapter/mod.js';
import { PAGES, SITE_ORIGIN, type SentriskPage } from './pages.ts';

type Row = Record<string, unknown>;
export interface ProposalStore { insert(p: Row): Promise<string> }

const toRow = (p: SentriskPage): Row => ({ path: p.path, title: p.title, seo_title: p.title, meta_description: p.description });

export function pagesTable(pages: SentriskPage[] = PAGES) {
  const rows = pages.map(toRow);
  const pick = (row: Row, columns: string[]) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null]));
  return {
    async count(col: string) {
      return rows.filter((r) => r[col] != null).length;
    },
    async list({ columns, notNullColumn, offset, limit, orderBy }: { columns: string[]; notNullColumn: string; offset: number; limit: number; orderBy: string }) {
      return rows.filter((r) => r[notNullColumn] != null)
        .sort((a, b) => String(a[orderBy]).localeCompare(String(b[orderBy])))
        .slice(offset, offset + limit)
        .map((r) => pick(r, columns));
    },
    async findOne(col: string, value: string, columns: string[]) {
      const row = rows.find((r) => r[col] === value);
      return row ? pick(row, columns) : null;
    },
    async updateGuarded(): Promise<number> {
      throw new Error('sentrisk-ci: marketing pages are code; writes go through sentrisk_proposals');
    },
  };
}

export function marketingStorage(proposals: ProposalStore, pages: SentriskPage[] = PAGES) {
  const storage = createTableStorage({
    table: pagesTable(pages),
    proposals,
    writeMode: 'queue',
    key: 'path',
    baseUrl: SITE_ORIGIN,
    languages: { en: { url: 'path', title: 'title', seo_title: 'seo_title', meta_description: 'meta_description' } },
  });
  return { ...storage, name: 'cortiq-marketing-routes' };
}
