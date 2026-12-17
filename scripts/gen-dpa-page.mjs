// Generates src/content/dpa.ts (the /dpa/ page) from DPA.md, so the legal master stays one file.
//
//   node scripts/gen-dpa-page.mjs          rewrite dpa.ts
//   node scripts/gen-dpa-page.mjs --check  exit 1 if dpa.ts is out of date (part of `npm run build`)
//
// Supported Markdown, which is all DPA.md uses: ## sections, ### subheadings, paragraphs, - lists,
// pipe tables, *italic* paragraphs, a > blockquote, --- separators, [links](…) and **bold**.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DPA_FILE = fileURLToPath(new URL('../DPA.md', import.meta.url));
export const PAGE_FILE = fileURLToPath(new URL('../src/content/dpa.ts', import.meta.url));
const REPO_BLOB = 'https://github.com/ExpandTalk-Corporation/Cortiq/blob/main/';

// Links: own-site URLs become internal paths, repo-relative files point at GitHub.
function inlineText(s) {
  return s
    .replace(/\]\(\.\/([^)]+)\)/g, `](${REPO_BLOB}$1)`)
    .replace(/\(https:\/\/cortiq\.se(\/[^)\s]*)\)/g, '([cortiq.se$1]($1))')
    .replace(/\]\(https:\/\/cortiq\.se\)/g, '](/)');
}

const slug = (heading) => heading.replace(/^\d+\.\s*/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => inlineText(c.trim()));

export function parseDpa(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const version = /\*\*Version:\*\*\s*(.+?)\s*$/m.exec(md)?.[1];
  if (!version) throw new Error('DPA.md: no **Version:** line');

  const intro = { id: 'parties', heading: 'Parties', blocks: [] };
  const sections = [intro];
  let current = intro;
  let history = null;
  let afterRule = false;

  // Group lines into blocks separated by blank lines.
  const chunks = [];
  let buf = [];
  for (const line of lines) {
    if (line.trim() === '') { if (buf.length) chunks.push(buf); buf = []; } else buf.push(line);
  }
  if (buf.length) chunks.push(buf);

  for (const chunk of chunks) {
    const first = chunk[0];
    if (first.startsWith('# ')) continue;
    if (first.trim() === '---') { afterRule = true; continue; }
    if (first.startsWith('**Version:**')) continue; // shown in the lead
    if (first.startsWith('## ')) {
      current = { id: slug(first.slice(3)), heading: first.slice(3).trim(), blocks: [] };
      sections.push(current);
      afterRule = false;
      continue;
    }
    if (first.startsWith('### ')) {
      current.blocks.push({ type: 'p', text: `**${first.slice(4).trim()}**` });
      continue;
    }
    if (first.startsWith('> ')) {
      intro.blocks.push({ type: 'note', tone: 'info', text: inlineText(chunk.map((l) => l.replace(/^>\s?/, '')).join(' ')) });
      continue;
    }
    if (first.startsWith('|')) {
      const [head, , ...rows] = chunk;
      const h = cells(head);
      current.blocks.push({
        type: 'table',
        head: h.every((c) => c === '') ? ['Topic', 'Details'] : h,
        rows: rows.map(cells),
      });
      continue;
    }
    if (first.startsWith('- ')) {
      const items = chunk.map((l) => inlineText(l.replace(/^- /, '')));
      const prev = current.blocks.at(-1);
      // "- a\n\n- b" in Markdown is one loose list.
      if (prev?.type === 'list' && prev.loose) prev.items.push(...items);
      else current.blocks.push({ type: 'list', items, loose: chunk.length === 1 });
      continue;
    }
    if (/^\*[^*].*\*$/.test(chunk.join(' '))) {
      // Italic paragraphs after the last section's rule are the version line and change history.
      if (afterRule && !history) {
        history = { id: 'version-history', heading: 'Version history', blocks: [] };
        sections.push(history);
        current = history;
      }
      current.blocks.push({ type: 'p', text: inlineText(chunk.join(' ').slice(1, -1)) });
      continue;
    }
    if (chunk.length > 2) {
      // Address-style lines (section 11): first line as a paragraph, the rest as a list.
      current.blocks.push({ type: 'p', text: inlineText(first) });
      current.blocks.push({ type: 'list', items: chunk.slice(1).map(inlineText) });
      continue;
    }
    current.blocks.push({ type: 'p', text: inlineText(chunk.join(' ')) });
  }

  for (const s of sections) for (const b of s.blocks) delete b.loose;
  return { version, sections };
}

export function renderPage(md = readFileSync(DPA_FILE, 'utf8')) {
  const { version, sections } = parseDpa(md);
  const page = {
    path: '/dpa/',
    breadcrumb: [{ label: 'Data Processing Agreement', path: '/dpa/' }],
    cta: false,
    eyebrow: 'Legal',
    h1: 'Data Processing Agreement',
    lead: `Version ${version} This agreement governs how CortIQ processes your website visitors' personal data on your behalf (GDPR art. 28). It is part of the [Terms of Service](/terms/).`,
    sections,
    related: [
      { label: 'Terms of Service', path: '/terms/' },
      { label: 'Privacy policy', path: '/privacy/' },
      { label: 'Security', path: '/security/' },
    ],
  };
  return [
    '// Generated by scripts/gen-dpa-page.mjs from DPA.md. Do not edit: change DPA.md and rerun the script.',
    "import type { ContentPageData } from './types';",
    '',
    `export const DPA: ContentPageData = ${JSON.stringify(page, null, 2)};`,
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const want = renderPage();
  let have = '';
  try { have = readFileSync(PAGE_FILE, 'utf8'); } catch { /* first run */ }
  if (process.argv.includes('--check')) {
    if (have.replace(/\r\n/g, '\n') !== want) {
      console.error('src/content/dpa.ts is out of date: run node scripts/gen-dpa-page.mjs and commit it.');
      process.exit(1);
    }
  } else {
    writeFileSync(PAGE_FILE, want);
    console.log(`wrote ${PAGE_FILE}`);
  }
}
