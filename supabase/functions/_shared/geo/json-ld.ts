// JSON-LD in a page's HTML: the one reader for geo-analyze (schema types, dates, LocalBusiness fields).
// A page may hold several <script type="application/ld+json"> blocks; each is an object, an array, or an
// object with an "@graph" array (often WebSite + Organization + WebPage in one block). "@type" may be a
// string or an array of strings. Malformed blocks are skipped.

export type JsonLdNode = Record<string, unknown>;

const isNode = (v: unknown): v is JsonLdNode => typeof v === 'object' && v !== null && !Array.isArray(v);

function collect(value: unknown, out: JsonLdNode[], depth: number): void {
  if (depth > 5) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, out, depth + 1);
    return;
  }
  if (!isNode(value)) return;
  out.push(value);
  if (value['@graph'] !== undefined) collect(value['@graph'], out, depth + 1);
}

// Any attribute order, quoted or unquoted type, MIME parameters ("; charset=utf-8").
const LD_SCRIPT = /<script\b[^>]*?\stype\s*=\s*["']?\s*application\/ld\+json\b[^>]*>([\s\S]*?)<\/script\s*>/gi;

/** Every top-level and @graph node, in page order. Nested properties are not walked. */
export function jsonLdNodes(html: string): JsonLdNode[] {
  const out: JsonLdNode[] = [];
  for (const m of html.matchAll(LD_SCRIPT)) {
    // Some CMSs wrap the JSON in a CDATA section or an HTML comment.
    const body = m[1].trim().replace(/^(?:<!\[CDATA\[|<!--)/, '').replace(/(?:\]\]>|-->)$/, '');
    try {
      collect(JSON.parse(body), out, 0);
    } catch { /* malformed JSON-LD */ }
  }
  return out;
}

/** A node's types: "@type" as a string or an array of strings. */
export function nodeTypes(node: JsonLdNode): string[] {
  const t = node['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string' && x.length > 0);
}

/** All schema.org types on the page, each once. */
export function extractSchemaTypes(html: string): string[] {
  return [...new Set(jsonLdNodes(html).flatMap(nodeTypes))];
}
