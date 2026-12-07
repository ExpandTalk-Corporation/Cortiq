#!/usr/bin/env node
// scripts/mcp-test/make-baseline.mjs
//
// Builds the CortIQ-only schema baseline for the local/CI test stack from a prod schema dump.
//
//   supabase db dump -f <outside-the-repo>/prod-schema.sql        (schema only; never commit it)
//   node scripts/mcp-test/make-baseline.mjs <outside-the-repo>/prod-schema.sql
//
// Writes supabase/tests/baseline/cortiq-schema.sql. The prod database is shared with other, unrelated apps; their
// tables, views, functions and everything that references them are dropped. What counts as CortIQ is derived from the
// repo (supabase/migrations/*.sql + src/integrations/supabase/types.ts) plus the small EXCEPTIONS constant below.
// The output is safety-scanned (emails, URLs, keys, optional private name denylist); any hit = non-zero exit.
//
// Optional: CORTIQ_NAME_DENYLIST=<path to a local, uncommitted file, one name per line> adds a name check.

import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BASELINE_PATH = join(ROOT, 'supabase', 'tests', 'baseline', 'cortiq-schema.sql');

// ---------------------------------------------------------------------------------------------------------------
// Explicit exceptions to the repo-derived allowlist. Keep this small and give a reason for every entry.
// ---------------------------------------------------------------------------------------------------------------
export const EXCEPTIONS = {
  // Tables that no CortIQ migration creates but CortIQ code depends on.
  tables: [
    // src/hooks/useOrganization.tsx reads member names from public.profiles (id, full_name, avatar_url).
    'profiles',
    // Archives of the retired ai_citations data (step B, 2026-11-22, run outside a migration); kept on purpose and
    // named by 20261215000001_harden_anonymize_ip.sql / 20261213000001_drop_ai_citations.sql.
    'ai_citations_archive_20261212',
    'ai_bot_traffic_citation_archive_20261212',
    'ai_bot_probe_signals_citation_archive_20261212',
  ],
  // Extensions the kept objects need (pg_dump lists every extension of the shared DB).
  extensions: [
    'pg_cron', //            CortIQ migrations schedule jobs (cron.schedule)
    'pg_net', //             net.http_post from cron/alert functions
    'pgcrypto', //           gen_random_bytes / digest in CortIQ functions
    'uuid-ossp', //          uuid_generate_v4() column defaults
    'supabase_vault', //     vault.decrypted_secrets in CortIQ functions
    'pg_stat_statements', // Supabase default; harmless
  ],
  // Names never kept even if the repo mentions them (none today).
  deny: [],
};

// Hosts that may appear in http(s) URLs in the baseline (API hosts used by CortIQ code, docs hosts, placeholders).
export const URL_HOST_ALLOW = [
  /(^|\.)supabase\.co$/, /(^|\.)supabase\.com$/, /(^|\.)googleapis\.com$/, /(^|\.)google\.com$/,
  /(^|\.)anthropic\.com$/, /(^|\.)resend\.com$/, /(^|\.)cortiq\.se$/,
  /(^|\.)example\.(com|org|net|test)$/, /^localhost$/, /^127\.0\.0\.1$/,
];
// Email domains allowed in the baseline (placeholders only).
const EMAIL_DOMAIN_ALLOW = [/(^|\.)example\.(com|org|net|test)$/];
// Domain-looking tokens that are fine without human review.
const DOMAIN_REVIEW_IGNORE = [
  ...URL_HOST_ALLOW,
  // SQL / code identifiers that look like domains: schema.table, table.column, jsonb paths.
];

// ---------------------------------------------------------------------------------------------------------------
// Repo-derived allowlist
// ---------------------------------------------------------------------------------------------------------------
const ident = String.raw`(?:"?public"?\s*\.\s*)?"?([A-Za-z_][A-Za-z0-9_]*)"?`;

export function repoAllowlist(root = ROOT) {
  const migDir = join(root, 'supabase', 'migrations');
  const sql = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(migDir, f), 'utf8')).join('\n');
  const grab = (re) => new Set([...sql.matchAll(re)].map((m) => m[1].toLowerCase()));
  const tables = grab(new RegExp(String.raw`CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?` + ident, 'gi'));
  for (const t of grab(new RegExp(String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?\S+\s+RENAME\s+TO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?`, 'gi'))) tables.add(t);
  const functions = grab(new RegExp(String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+` + ident + String.raw`\s*\(`, 'gi'));
  const views = grab(new RegExp(String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?` + ident, 'gi'));
  const types = grab(new RegExp(String.raw`CREATE\s+TYPE\s+` + ident, 'gi'));

  // types.ts: Functions / Views / Enums of the public schema. It is generated from the shared prod DB, so it also
  // lists other apps' objects: a types.ts name counts only when CortIQ code (src/, supabase/functions/) uses it.
  const ts = readFileSync(join(root, 'src', 'integrations', 'supabase', 'types.ts'), 'utf8');
  const section = (name) => {
    const start = ts.indexOf(`\n    ${name}: {`);
    if (start < 0) return new Set();
    const end = ts.indexOf('\n    }', start + 1);
    return new Set([...ts.slice(start, end).matchAll(/^      ([a-z_][a-z0-9_]*): /gm)].map((m) => m[1]));
  };
  const tsFunctions = section('Functions');
  const tsViews = section('Views');
  const tsEnums = section('Enums');

  const code = codeText(root);
  const usedInCode = (name) => new RegExp(String.raw`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(code);
  for (const set of [tsFunctions, tsViews, tsEnums]) for (const n of [...set]) if (!usedInCode(n)) set.delete(n);

  for (const t of EXCEPTIONS.tables) tables.add(t);
  for (const d of EXCEPTIONS.deny) { tables.delete(d); functions.delete(d); views.delete(d); types.delete(d); }
  return {
    tables,
    functions: new Set([...functions, ...[...tsFunctions].filter((f) => !EXCEPTIONS.deny.includes(f))]),
    views: new Set([...views, ...[...tsViews].filter((v) => !EXCEPTIONS.deny.includes(v))]),
    types: new Set([...types, ...tsEnums]),
    sources: { migrationTables: tables.size, tsFunctions: tsFunctions.size, tsViews: tsViews.size, tsEnums: tsEnums.size },
  };
}

// All CortIQ application code except the generated types file.
function codeText(root) {
  const parts = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
      else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !p.endsWith(join('supabase', 'types.ts'))) parts.push(readFileSync(p, 'utf8'));
    }
  };
  walk(join(root, 'src'));
  walk(join(root, 'supabase', 'functions'));
  return parts.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Dump parsing
// ---------------------------------------------------------------------------------------------------------------
// Splits SQL into statements, honouring '...', "...", $tag$...$tag$, -- and /* */ comments.
export function splitStatements(text) {
  const out = [];
  let i = 0, start = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "'" ) { i++; while (i < n) { if (text[i] === "'") { if (text[i + 1] === "'") { i += 2; continue; } break; } i++; } i++; continue; }
    if (c === '"') { i++; while (i < n && text[i] !== '"') i++; i++; continue; }
    if (c === '-' && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64));
      if (m) { const e = text.indexOf(m[0], i + m[0].length); i = e < 0 ? n : e + m[0].length; continue; }
    }
    if (c === ';') {
      const s = text.slice(start, i + 1).trim();
      if (s) out.push(s);
      start = i + 1;
    }
    i++;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

// Strip leading comment lines so classification sees the statement itself.
const stripLeadingComments = (s) => s.replace(/^(?:\s*--[^\n]*\n)+/, '').trim();

const Q = String.raw`"?([A-Za-z_][A-Za-z0-9_]*)"?`; // optionally quoted identifier
const PQ = String.raw`"?public"?\."?([A-Za-z_][A-Za-z0-9_]*)"?`; // public-qualified identifier

// Returns { kind, obj: {type, name} | null, keepAlways? }
export function classify(stmt) {
  const s = stripLeadingComments(stmt);
  let m;
  const R = (re) => (m = new RegExp(re, 'is').exec(s));
  if (/^(SET|RESET)\s/i.test(s) || /^SELECT\s+pg_catalog\.set_config/i.test(s)) return { kind: 'session', obj: null };
  if (R(String.raw`^CREATE EXTENSION IF NOT EXISTS ${Q}`)) return { kind: 'extension', obj: { type: 'extension', name: m[1] } };
  if (/^COMMENT ON SCHEMA "public"/i.test(s) || /^GRANT USAGE ON SCHEMA "public"/i.test(s)) return { kind: 'schema', obj: null };
  if (/^ALTER DEFAULT PRIVILEGES/i.test(s)) return { kind: 'default_privileges', obj: null };
  if (R(String.raw`^ALTER PUBLICATION "supabase_realtime" OWNER`)) return { kind: 'publication', obj: null };
  if (R(String.raw`^ALTER PUBLICATION "supabase_realtime" ADD TABLE (?:ONLY )?${PQ}`)) return { kind: 'publication', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^(?:CREATE|ALTER) TYPE ${PQ}`)) return { kind: 'type', obj: { type: 'type', name: m[1] } };
  if (R(String.raw`^CREATE (?:OR REPLACE )?FUNCTION ${PQ}`)) return { kind: 'function', obj: { type: 'function', name: m[1] } };
  if (R(String.raw`^ALTER FUNCTION ${PQ}`)) return { kind: 'function', obj: { type: 'function', name: m[1] } };
  if (R(String.raw`^COMMENT ON FUNCTION ${PQ}`)) return { kind: 'comment', obj: { type: 'function', name: m[1] } };
  if (R(String.raw`^(?:GRANT|REVOKE) .*? ON FUNCTION ${PQ}`)) return { kind: 'grant', obj: { type: 'function', name: m[1] } };
  if (R(String.raw`^CREATE TABLE IF NOT EXISTS ${PQ}`)) return { kind: 'table', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^CREATE SEQUENCE IF NOT EXISTS ${PQ}`)) return { kind: 'sequence', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^ALTER SEQUENCE ${PQ}`)) return { kind: 'sequence', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^CREATE (?:OR REPLACE )?(?:MATERIALIZED )?VIEW ${PQ}`)) return { kind: 'view', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^ALTER (?:MATERIALIZED )?VIEW ${PQ}`)) return { kind: 'view', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^ALTER TABLE (?:ONLY )?${PQ}`)) {
    const kind = /\bADD CONSTRAINT\b/i.test(s) ? 'constraint' : /ROW LEVEL SECURITY/i.test(s) ? 'rls' : 'table';
    return { kind, obj: { type: 'relation', name: m[1] } };
  }
  if (R(String.raw`^CREATE (?:UNIQUE )?INDEX .*? ON (?:ONLY )?${PQ}`)) return { kind: 'index', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^CREATE (?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER .*? ON ${PQ}`)) return { kind: 'trigger', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^CREATE POLICY .*? ON ${PQ}`)) return { kind: 'policy', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^COMMENT ON POLICY .*? ON ${PQ}`)) return { kind: 'comment', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^COMMENT ON (?:TABLE|VIEW|MATERIALIZED VIEW|SEQUENCE) ${PQ}`)) return { kind: 'comment', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^COMMENT ON COLUMN ${PQ}`)) return { kind: 'comment', obj: { type: 'relation', name: m[1] } };
  if (R(String.raw`^COMMENT ON TYPE ${PQ}`)) return { kind: 'comment', obj: { type: 'type', name: m[1] } };
  if (R(String.raw`^(?:GRANT|REVOKE) .*? ON (?:TABLE|SEQUENCE) ${PQ}`)) return { kind: 'grant', obj: { type: 'relation', name: m[1] } };
  return { kind: 'unknown', obj: null };
}

// Every public.X referenced in a statement (qualified only: pg_dump qualifies everything it writes itself; function
// bodies are reported separately for unqualified mentions).
export function qualifiedRefs(stmt) {
  return new Set([...stmt.matchAll(/"?public"?\s*\.\s*"?([A-Za-z_][A-Za-z0-9_]*)"?/g)].map((x) => x[1].toLowerCase()));
}

// ---------------------------------------------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------------------------------------------
export function buildBaseline(dumpText, allow) {
  const stmts = splitStatements(dumpText).map((text) => ({ text, ...classify(text) }));
  const unknown = stmts.filter((s) => s.kind === 'unknown');
  if (unknown.length) {
    throw new Error(`unclassified statements in dump (extend classify()):\n${unknown.slice(0, 5).map((u) => u.text.slice(0, 200)).join('\n---\n')}`);
  }

  // Objects present in the dump.
  const dumpRel = new Set(), dumpFn = new Set(), dumpType = new Set(), dumpTables = new Set();
  const seqOwner = new Map();
  for (const s of stmts) {
    if (!s.obj) continue;
    const n = s.obj.name.toLowerCase();
    if (s.obj.type === 'relation') dumpRel.add(n);
    if (s.obj.type === 'function') dumpFn.add(n);
    if (s.obj.type === 'type') dumpType.add(n);
    if (s.kind === 'table' && /^CREATE TABLE/i.test(stripLeadingComments(s.text))) dumpTables.add(n);
    const own = /^ALTER SEQUENCE "?public"?\."?(\w+)"? OWNED BY "?public"?\."?(\w+)"?\./i.exec(stripLeadingComments(s.text));
    if (own) seqOwner.set(own[1].toLowerCase(), own[2].toLowerCase());
  }
  // Identity sequences: ... AS IDENTITY ( SEQUENCE NAME "public"."x_seq"
  for (const s of stmts) {
    const idm = /^ALTER TABLE (?:ONLY )?"?public"?\."?(\w+)"?.*?SEQUENCE NAME "?public"?\."?(\w+)"?/is.exec(stripLeadingComments(s.text));
    if (idm) seqOwner.set(idm[2].toLowerCase(), idm[1].toLowerCase());
  }

  const keepRel = new Set(), keepFn = new Set(), keepType = new Set();
  for (const r of dumpRel) {
    if (allow.tables.has(r) && dumpTables.has(r)) keepRel.add(r);
    else if (allow.views.has(r) && !dumpTables.has(r) && !seqOwner.has(r)) keepRel.add(r);
  }
  for (const [seq, owner] of seqOwner) if (keepRel.has(owner)) keepRel.add(seq);
  for (const f of dumpFn) if (allow.functions.has(f)) keepFn.add(f);
  for (const t of dumpType) if (allow.types.has(t)) keepType.add(t);

  const objKept = (o) => (o.type === 'relation' ? keepRel : o.type === 'function' ? keepFn : keepType).has(o.name.toLowerCase());
  const known = (n) => dumpRel.has(n) || dumpFn.has(n) || dumpType.has(n);
  const isKept = (n) => keepRel.has(n) || keepFn.has(n) || keepType.has(n);
  const extensions = new Set(EXCEPTIONS.extensions);

  // Iterate: drop every statement that references a dropped public object; a dropped view/function cascades.
  const dropReason = new Map();
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of stmts) {
      if (dropReason.has(s)) continue;
      let reason = null;
      if (s.kind === 'extension') { if (!extensions.has(s.obj.name)) reason = 'extension not needed'; }
      else if (s.obj && !objKept(s.obj)) reason = `${s.obj.type} ${s.obj.name} not CortIQ`;
      else {
        for (const r of qualifiedRefs(s.text)) {
          if (known(r) && !isKept(r)) { reason = `references dropped ${r}`; break; }
        }
      }
      if (reason) {
        dropReason.set(s, reason);
        // A defining statement of a kept view/function/type that references dropped objects drops the object itself.
        if (s.obj && ['view', 'function', 'type'].includes(s.kind) && objKept(s.obj) && /^CREATE/i.test(stripLeadingComments(s.text))) {
          const n = s.obj.name.toLowerCase();
          keepRel.delete(n); keepFn.delete(n); keepType.delete(n);
        }
        changed = true;
      }
    }
  }

  const kept = stmts.filter((s) => !dropReason.has(s));
  const dropped = stmts.filter((s) => dropReason.has(s));

  // Unqualified mentions of dropped tables inside kept statements (function bodies with search_path = public).
  const droppedTables = [...dumpTables].filter((t) => !keepRel.has(t)).sort();
  const unqualified = [];
  for (const s of kept) {
    for (const t of droppedTables) {
      if (new RegExp(String.raw`(?<![\w."])${t}(?![\w"])`, 'i').test(s.text.replace(/"?public"?\."?\w+"?/g, ''))) {
        unqualified.push({ object: s.obj ? `${s.kind} ${s.obj.name}` : s.kind, table: t });
      }
    }
  }

  const count = (list) => {
    const c = {};
    for (const s of list) c[s.kind] = (c[s.kind] || 0) + 1;
    return Object.fromEntries(Object.entries(c).sort());
  };
  return {
    kept,
    droppedTables,
    droppedViews: [...dumpRel].filter((r) => !dumpTables.has(r) && !seqOwner.has(r) && !keepRel.has(r)).sort(),
    droppedFunctions: [...dumpFn].filter((f) => !keepFn.has(f)).sort(),
    keptTables: [...dumpTables].filter((t) => keepRel.has(t)).sort(),
    keptCount: count(kept),
    droppedCount: count(dropped),
    unqualified,
  };
}

// Statement order: pg_dump's order is already dependency-safe and deterministic for one dump; keep it, but normalise
// whitespace so the output does not depend on the dump's blank-line padding.
// A fresh Supabase CLI stack bootstraps with its own `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
// GRANT ... TO anon, authenticated` rule, so every object the replayed baseline creates gets a *direct* grant to
// anon/authenticated at CREATE time — independent of, and not undone by, any `REVOKE ... FROM PUBLIC` statement in
// the dump itself (PUBLIC-pseudo-role vs. a direct role grant). Emitting the REVOKE below before the first kept
// object neutralises that local-only bootstrap rule; the dump's own trailing ALTER DEFAULT PRIVILEGES statements
// (kept further down, kind `default_privileges`) then restore prod's standing defaults for later migrations.
const DEFAULT_PRIVILEGES_REVOKE = [
  'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;',
  'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;',
  'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;',
].join('\n');

export function render(kept, { source, date }) {
  const header = [
    '-- CortIQ schema baseline for the local/CI test stack (public schema, CortIQ objects only).',
    `-- Source: prod schema-only dump (supabase db dump), taken ${date}. Other apps' objects sharing that database`,
    '-- are removed (they are modelled by supabase/tests/fixtures/other-apps-grants.sql under aliases).',
    `-- Generator: scripts/mcp-test/make-baseline.mjs (${source}).`,
    '-- DO NOT EDIT BY HAND. Regenerate with: node scripts/mcp-test/make-baseline.mjs <path-to-prod-schema-dump.sql>',
    '-- (the raw dump stays outside the repo).',
    '--',
    '-- The statements below undo the local Supabase CLI stack\'s own bootstrap default-privilege rule (it grants',
    '-- anon/authenticated on every object created from here on, which prod does not); the dump\'s own',
    '-- ALTER DEFAULT PRIVILEGES statements further down restore prod\'s real defaults for later migrations.',
    '',
  ].join('\n');
  const body = kept.map((s) => s.text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n')).join('\n\n');
  return `${header}\n${DEFAULT_PRIVILEGES_REVOKE}\n\n${body}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// Safety scan
// ---------------------------------------------------------------------------------------------------------------
const hostAllowed = (h) => URL_HOST_ALLOW.some((re) => re.test(h.toLowerCase()));

export function safetyScan(text, { denylist = [] } = {}) {
  const problems = [];
  const lines = text.split('\n');
  const where = (idx) => {
    const line = text.slice(0, idx).split('\n').length;
    return `line ${line}`;
  };
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g)) {
    if (!EMAIL_DOMAIN_ALLOW.some((re) => re.test(m[1].toLowerCase()))) problems.push(`email ${m[0]} (${where(m.index)})`);
  }
  for (const m of text.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/gi)) {
    if (!hostAllowed(m[1])) problems.push(`URL host ${m[1]} (${where(m.index)})`);
  }
  for (const m of text.matchAll(/\beyJ[A-Za-z0-9_-]{8,}/g)) problems.push(`JWT-like token (${where(m.index)})`);
  for (const m of text.matchAll(/\b(?:sk|re|rk|pk)_(?:live_|test_)?[A-Za-z0-9]{16,}/g)) problems.push(`API-key-like token ${m[0].slice(0, 6)}… (${where(m.index)})`);
  for (const m of text.matchAll(/\b(?:sb_secret|sb_publishable|ghp|gho|xox[abp]|AKIA)[_A-Za-z0-9-]{12,}/g)) problems.push(`API-key-like token ${m[0].slice(0, 6)}… (${where(m.index)})`);
  for (const m of text.matchAll(/(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g)) problems.push(`long hex string (${where(m.index)})`);
  for (const m of text.matchAll(/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/_-])/g)) {
    // Long base64-looking runs: require a mix of upper, lower and digits (identifiers are snake_case).
    if (/[A-Z]/.test(m[0]) && /[a-z]/.test(m[0]) && /[0-9]/.test(m[0])) problems.push(`base64-like secret (${where(m.index)})`);
  }
  for (const name of denylist) {
    const re = new RegExp(String.raw`(?<![\p{L}\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\p{L}\p{N}])`, 'iu');
    const hit = re.exec(text);
    if (hit) problems.push(`denylisted name #${denylist.indexOf(name) + 1} (${where(hit.index)})`);
  }

  // Domain-looking tokens for human review (not a failure).
  const domains = new Map();
  const TLD = 'se|com|nu|net|org|io|ai|app|dev|co|eu|de|uk|fi|no|dk|biz|info|shop|store|online|site|tech|cloud';
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.@-])((?:[a-z0-9-]+\.)+(?:${TLD}))(?![\w.-]*\()(?![\w-])`, 'gi'))) {
    const d = m[1].toLowerCase();
    if (DOMAIN_REVIEW_IGNORE.some((re) => re.test(d))) continue;
    domains.set(d, (domains.get(d) || 0) + 1);
  }
  void lines;
  return { problems, domains: [...domains.entries()].sort((a, b) => a[0].localeCompare(b[0])) };
}

export function readDenylist(env = process.env) {
  const p = env.CORTIQ_NAME_DENYLIST;
  if (!p) return null;
  return readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// ---------------------------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------------------------
function main(argv) {
  const args = argv.slice(2);
  if (args[0] === '--scan') {
    const file = args[1] || BASELINE_PATH;
    const deny = readDenylist();
    const { problems, domains } = safetyScan(readFileSync(file, 'utf8'), { denylist: deny || [] });
    report(problems, domains, deny);
    return problems.length ? 1 : 0;
  }
  const dumpPath = args[0];
  if (!dumpPath) {
    console.error('usage: node scripts/mcp-test/make-baseline.mjs <prod-schema-dump.sql> [--date YYYY-MM-DD]\n       node scripts/mcp-test/make-baseline.mjs --scan [file]');
    return 2;
  }
  if (resolve(dumpPath).toLowerCase().startsWith(ROOT.toLowerCase())) {
    console.error('refusing a dump inside the repo: keep the raw prod dump outside the working tree');
    return 2;
  }
  const dateIdx = args.indexOf('--date');
  const date = dateIdx > 0 ? args[dateIdx + 1] : new Date().toISOString().slice(0, 10);
  const allow = repoAllowlist();
  const res = buildBaseline(readFileSync(dumpPath, 'utf8').replace(/\r\n/g, '\n'), allow);
  const out = render(res.kept, { source: 'allowlist from supabase/migrations + src/integrations/supabase/types.ts', date });

  console.log(`allowlist: ${allow.tables.size} tables, ${allow.functions.size} functions, ${allow.views.size} views, ${allow.types.size} types (types.ts: ${JSON.stringify(allow.sources)})`);
  console.log('kept per kind:   ', JSON.stringify(res.keptCount));
  console.log('dropped per kind:', JSON.stringify(res.droppedCount));
  console.log(`kept tables: ${res.keptTables.length}`);
  console.log(`dropped tables (${res.droppedTables.length}): ${res.droppedTables.join(', ')}`);
  console.log(`dropped views (${res.droppedViews.length}): ${res.droppedViews.join(', ')}`);
  console.log(`dropped functions (${res.droppedFunctions.length}): ${res.droppedFunctions.join(', ')}`);
  if (res.unqualified.length) {
    console.log('WARNING unqualified mentions of dropped tables in kept statements (review):');
    for (const u of res.unqualified) console.log(`  ${u.object} -> ${u.table}`);
  }

  const deny = readDenylist();
  const { problems, domains } = safetyScan(out, { denylist: deny || [] });
  report(problems, domains, deny);
  if (problems.length) {
    console.error('safety scan failed: baseline NOT written');
    return 1;
  }
  mkdirSync(dirname(BASELINE_PATH), { recursive: true });
  writeFileSync(BASELINE_PATH, out);
  console.log(`wrote ${BASELINE_PATH.slice(ROOT.length + 1)} (${out.length} bytes)`);
  return 0;
}

function report(problems, domains, deny) {
  console.log(deny ? `name denylist: ${deny.length} names checked` : 'name denylist: skipped (CORTIQ_NAME_DENYLIST not set)');
  if (domains.length) {
    console.log('domain-looking tokens for human review:');
    for (const [d, c] of domains) console.log(`  ${d} (${c})`);
  } else console.log('domain-looking tokens for human review: none');
  if (problems.length) {
    console.error(`safety scan: ${problems.length} problem(s)`);
    for (const p of problems) console.error(`  ${p}`);
  } else console.log('safety scan: clean');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = main(process.argv);
}
