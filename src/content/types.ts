// Content model for documentation and integration pages. Pages are plain data
// rendered by src/components/ContentPage.tsx, so copy can be reviewed (and
// guarded by tests) without wading through layout code.
//
// Inline text supports two markers: [label](/path/) for links and `code`.

export type Block =
  | { type: 'p'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'steps'; items: string[] }
  | { type: 'code'; code: string; lang?: string }
  | { type: 'note'; tone?: 'info' | 'warning'; text: string }
  | { type: 'terms'; items: Term[] }
  /** A small table; every cell supports the inline markers. */
  | { type: 'table'; head: string[]; rows: string[][] };

/** A glossary entry. Pages with terms also get a schema.org DefinedTermSet. */
export interface Term {
  /** Anchor id, so a term can be linked as /glossary/#id. */
  id: string;
  term: string;
  definition: string;
  /** How the figure is calculated, e.g. 'conversions ÷ visits × 100'. */
  formula?: string;
  /** How it relates to the GA4 metric of the same or similar name. */
  ga4?: string;
}

export interface Section {
  /** Anchor id, also used for the on-page table of contents. */
  id: string;
  heading: string;
  blocks: Block[];
}

export interface ContentPageData {
  /** Registry path, e.g. '/integrations/wordpress/'. */
  path: string;
  breadcrumb: { label: string; path: string }[];
  /** Page language; 'sv' translates the page chrome and sets <html lang>. Default English. */
  lang?: 'en' | 'sv';
  /** false hides the "Try it on your own site" call to action (legal pages). */
  cta?: boolean;
  eyebrow: string;
  h1: string;
  lead: string;
  /** Honest maturity label shown next to the heading, e.g. 'Beta'. */
  status?: string;
  sections: Section[];
  related?: { label: string; path: string }[];
}
