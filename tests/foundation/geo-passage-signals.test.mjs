// AI Visibility feedback round (2026-12-22): per-passage signals, numbers with (non-breaking) space
// thousands separators, advice only for what a passage lacks, the ARD manifest at /.well-known/ard.json
// first, and Lighthouse commands for both screen widths. Fixtures are synthetic (example.com).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scorePassage, countFigures, analyzeCitability } from '../../supabase/functions/_shared/geo/citability.ts';
import { buildFixBrief } from '../../supabase/functions/_shared/geo/fix-brief.ts';
import { validateArd, ardDraft } from '../../supabase/functions/_shared/geo/ard.ts';
import { checkLlmsTxt, lighthouseCommands, LIGHTHOUSE_WIDTHS } from '../../supabase/functions/_shared/geo/site-checks.ts';
import { loadHandler } from './ts-handler.mjs';

const NBSP = ' ';
const NNBSP = ' ';

test('figures: a thousands group after a space, U+00A0 or U+202F is one number', () => {
  for (const sep of [' ', NBSP, NNBSP]) assert.equal(countFigures(`7${sep}931 besökare`), 1, JSON.stringify(sep));
  assert.equal(countFigures('7,931 users'), 1);
  assert.equal(countFigures('4.2% of requests in 2025'), 2);
  assert.equal(countFigures('1 200 000 kr'), 1);
  // A year next to a three-digit number is not one number.
  assert.equal(countFigures('In 2024 120 sites'), 2);
  assert.equal(countFigures('No numbers here'), 0);
});

test('units: "7 931 users" counts as a unit figure whatever the space, in English and Swedish', () => {
  const en = (n) => `Example Corp is a site with ${n} users. It measured the result in a careful way with a clear method.`;
  const plain = scorePassage(en('7931'), '', 'en').breakdown.statisticalDensity;
  for (const sep of [' ', NBSP, NNBSP]) {
    assert.equal(scorePassage(en(`7${sep}931`), '', 'en').breakdown.statisticalDensity, plain, JSON.stringify(sep));
  }
  const sv = (n) => `Exempelbolaget är en webbplats med ${n} besökare i månaden. Vi mätte resultatet med en tydlig metod.`;
  const svPlain = scorePassage(sv('7931'), '', 'sv').breakdown.statisticalDensity;
  for (const sep of [' ', NBSP, NNBSP]) {
    assert.equal(scorePassage(sv(`7${sep}931`), '', 'sv').breakdown.statisticalDensity, svPlain, JSON.stringify(sep));
  }
});

test('decode: &nbsp;, &#160;, &#xa0; and &#8239; inside a number read as one number', () => {
  for (const ent of ['&nbsp;', '&#160;', '&#xa0;', '&#xA0;', '&#8239;']) {
    const html = `<h2>Visitors</h2><p>The site had 7${ent}931 visitors in the measured month, according to the site's own server logs for the period.</p><p>Visits are counted once per person and day, so a reader who comes back in the evening is not counted twice. Bots that announce themselves are left out of this count, and so are visits that the site owner made while testing the pages.</p>`;
    const page = analyzeCitability(html);
    const p = page.top[0];
    assert.match(p.preview, /7 931 visitors/, ent);
    assert.equal(p.signals.figures, 1, ent);
  }
});

const LONG = 'This sentence keeps going with one clause after another and never stops to let the reader breathe because it has far more than twenty five words in it.';

test('signals: long sentences, direct answer, figures, named sources and back-references per passage', () => {
  const s = scorePassage(`${LONG} It was good. They liked it and it helped them.`, 'Notes', 'en').signals;
  assert.equal(s.longSentenceCount, 1);
  assert.equal(s.longSentences[0].words, LONG.split(/\s+/).length);
  assert.match(s.longSentences[0].start, /^This sentence keeps going/);
  assert.equal(s.figures, 0);
  assert.deepEqual(s.namedSources, []);
  assert.equal(s.sourcePhrase, false);
  assert.deepEqual(s.backRefs[0], { word: 'it', count: 5 });
  assert.ok(s.backRefShare >= s.backRefLimit);

  const good = scorePassage('Agentic fetch is a request an AI assistant makes for a user. According to Eurostat, 42% of firms used AI in 2025.', 'What is an agentic fetch?', 'en').signals;
  assert.equal(good.directAnswer, true);
  assert.equal(good.longSentenceCount, 0);
  assert.equal(good.figures, 2);
  assert.deepEqual(good.namedSources, ['Eurostat']);
  assert.equal(good.sourcePhrase, true);
});

const audit = (bottom, extra = {}) => ({
  url: 'https://example.com/guide', created_at: '2026-12-22T10:00:00Z', score_version: 6,
  overall_score: 50, content_score: 50, technical_score: 50, schema_score: 50, crawler_score: 50, freshness_score: 50,
  citability_score: 40, citability_details: { passages: bottom.length, bottom, language: 'en', reliable: true },
  findings: {}, recommendations: [], schema_types: [], crawler_access: {}, ...extra,
});

function passage(text, heading) {
  return scorePassage(text, heading, 'en');
}

test('fix brief: advice only for what each passage lacks, with its own values; no identical lists', () => {
  const weak = passage(`${LONG} It was good. They liked it and it helped them a lot with that.`, 'Weak');
  const sourced = passage('Example Corp is a tool for site owners. According to Eurostat, 42% of firms used AI in 2025, and for example we measured 7 931 visits.', 'Sourced');
  // Stored v8 passages have 60+ words; the brief leaves shorter ones out.
  weak.total = 30; sourced.total = 55; weak.wordCount = 80; sourced.wordCount = 80;
  const md = buildFixBrief(audit([weak, sourced]));
  const sections = md.split(/^### \d+\. /m).slice(1).map((s) => s.split('\n## ')[0]);
  const weakSec = sections.find((s) => s.startsWith('"Weak"'));
  const sourcedSec = sections.find((s) => s.startsWith('"Sourced"'));
  assert.match(weakSec, /Measured: Long sentences \(over 25 words\): 1 of \d+ · Direct answer: (yes|no) · Figures: 0 · Named sources: none · Back-references: "it" ×\d/);
  assert.match(weakSec, /Split the sentence over 25 words: "This sentence keeps going/);
  assert.match(weakSec, /Replace words that point outside the passage .*"it" ×\d/);
  assert.match(weakSec, /Add a concrete figure/);
  // The sourced passage already has a direct answer, figures, a named source and an example.
  assert.match(sourcedSec, /Direct answer: yes · Figures: \d+ · Named sources: Eurostat/);
  for (const re of [/Open with a direct answer/, /Add a concrete figure/, /Name the source/, /Add first-hand evidence/, /Split the/]) {
    assert.doesNotMatch(sourcedSec, re, String(re));
  }
  const hints = (sec) => sec.split('\n').filter((l) => l.startsWith('- ')).join('\n');
  assert.notEqual(hints(weakSec), hints(sourcedSec));
});

test('fix brief: an old audit without signals still gets the dimension hints', () => {
  const old = { heading: 'Old', wordCount: 80, total: 30, grade: 'F', preview: 'x',
    breakdown: { answerBlockQuality: 0, selfContainment: 0, structuralReadability: 20, statisticalDensity: 15, uniquenessSignals: 10 } };
  const md = buildFixBrief(audit([old]));
  assert.match(md, /Open with a direct answer \("X is …"/);
  assert.doesNotMatch(md, /Measured:/);
});

test('ARD: required fields per entry, urn:air: identifier, url or data, 2–5 representativeQueries', () => {
  const ok = { entries: [{ identifier: 'urn:air:example.com:api', displayName: 'Example API', type: 'application/openapi+json', url: 'https://example.com/openapi.json', representativeQueries: ['a', 'b'] }] };
  assert.deepEqual(validateArd(ok), { valid: true, entries: 1, issues: [] });
  const withData = { entries: [{ ...ok.entries[0], url: undefined, data: {} }] };
  assert.equal(validateArd(withData).valid, true);
  assert.equal(validateArd({}).valid, false);
  const bad = validateArd({ entries: [{ identifier: 'example-api', representativeQueries: ['only one'] }] });
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.issues, [
    'entries[0]: "identifier" does not start with urn:air:',
    'entries[0]: no "displayName"',
    'entries[0]: no "type"',
    'entries[0]: neither "url" nor "data"',
    'entries[0]: 1 "representativeQueries" (2–5 required)',
  ]);
  const six = validateArd({ entries: [{ ...ok.entries[0], representativeQueries: ['1', '2', '3', '4', '5', '6'] }] });
  assert.match(six.issues[0], /6 "representativeQueries"/);
});

test('ARD draft: valid structure, URLs from llms.txt, every unknown value is a TODO', () => {
  const llms = checkLlmsTxt('# Example\n\n> Example site.\n\n## Agents\n- [MCP server](https://example.com/mcp): tools for agents\n- [REST API](https://example.com/openapi.json): OpenAPI spec\n- [Blog](https://example.com/blog/)\n', false);
  assert.equal(llms.agentResources.length, 2);
  const draft = JSON.parse(ardDraft('https://example.com', llms.agentResources));
  assert.equal(draft.entries.length, 2);
  assert.equal(draft.entries[0].url, 'https://example.com/mcp');
  assert.equal(draft.entries[0].type, 'application/mcp-server-card+json');
  assert.equal(draft.entries[1].type, 'application/openapi+json');
  for (const e of draft.entries) {
    assert.ok(e.identifier.startsWith('urn:air:example.com:'));
    assert.ok(e.representativeQueries.length >= 2 && e.representativeQueries.length <= 5);
    assert.match(e.displayName, /^TODO: verify/);
  }
  assert.deepEqual(checkLlmsTxt('# Example\n\n> Plain site.\n\n## Pages\n- [About](https://example.com/about)\n', false).agentResources, []);
});

test('fix brief: ARD task checks ard.json first and carries a draft; a11y task gives both Lighthouse widths', () => {
  const md = buildFixBrief(audit([], {
    findings: { llms: { agentResources: ['[MCP server](https://example.com/mcp)'] } },
    recommendations: [
      { key: 'ai_catalog_missing', priority: 'medium', category: 'AI access', issue: 'No ARD manifest', fix: 'Publish it.' },
      { key: 'control_names', priority: 'medium', category: 'AI access', issue: '1 button without an accessible name', fix: 'Name it.' },
    ],
  }));
  assert.match(md, /curl -sI https:\/\/example\.com\/\.well-known\/ard\.json/);
  assert.match(md, /```json\n\{[\s\S]*"urn:air:example\.com:TODO-verify-name-1"[\s\S]*"https:\/\/example\.com\/mcp"/);
  const lh = lighthouseCommands('https://example.com/guide');
  assert.ok(md.includes(`Mobile (default, emulated ${LIGHTHOUSE_WIDTHS.mobile} px wide): \`${lh.mobile}\``));
  assert.ok(md.includes(`Desktop (${LIGHTHOUSE_WIDTHS.desktop} px wide): \`${lh.desktop}\``));
  assert.match(lh.desktop, /--preset=desktop/);
  assert.doesNotMatch(lh.mobile, /--preset/);
  assert.match(md, /same at every screen width/);
});

// ── End to end: which manifest path is read, and when the missing manifest is not "optional" ──────

const siteId = '11111111-1111-4111-8111-111111111111';
const html = '<html lang="en"><head><title>Guide</title></head><body><h1>Guide</h1><button class="nav-toggle"><svg><path/></svg></button><p>' + 'word '.repeat(400) + '</p></body></html>';

function endpoint(files) {
  const inserts = [];
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; },
      maybeSingle: async () => (table === 'sites' ? { data: { id: siteId, url: 'https://example.com', company_id: 'u1' }, error: null } : { data: null, error: null }),
      insert(row) { inserts.push({ table, row }); return q; },
      single: async () => ({ data: { ...inserts.at(-1)?.row, id: 'a1' }, error: null }),
    };
    return q;
  };
  const service = { from: query, rpc: async () => ({ data: false, error: null }) };
  const userClient = { auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } };
  const res = (body, status = 200, type = 'text/html') => ({ status, body, headers: new Headers({ 'content-type': type }) });
  const handler = loadHandler(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), {
    env: { SUPABASE_URL: 'https://x.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' },
    fetch: async () => new Response('{}', { status: 500 }),
    mocks: {
      '_shared/supabase.ts': { createClient: (_u, key) => (key === 'service' ? service : userClient) },
      '_shared/safe-fetch.ts': {
        safeFetch: async (url) => {
          if (url.endsWith('/guide')) return res(html);
          const path = new URL(url).pathname;
          if (files[path]) return res(files[path].body, 200, files[path].type);
          return res('<html>app shell</html>', 200, 'text/html'); // SPA fallback: HTML 200 for any path
        },
      },
      'deno.land/std@0.168.0/http/server.ts': { serve: (fn) => { globalThis.__geoHandler = fn; } },
    },
  });
  const h = handler ?? globalThis.__geoHandler;
  return async () => {
    await (await h(new Request('https://x.invalid/fn', {
      method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ siteId, url: 'https://example.com/guide' }),
    }))).json();
    return inserts.find((i) => i.table === 'geo_audits').row;
  };
}

const manifest = JSON.stringify({ entries: [{ identifier: 'urn:air:example.com:api', displayName: 'Example API', type: 'application/openapi+json', url: 'https://example.com/openapi.json', representativeQueries: ['a', 'b'] }] });
const LLMS_WITH_MCP = '# Example\n\n> Example site.\n\n## Agents\n- [MCP server](https://example.com/mcp): tools for agents\n';

test('geo-analyze reads /.well-known/ard.json first and validates the fields', async () => {
  const row = await endpoint({ '/.well-known/ard.json': { body: manifest, type: 'application/json' } })();
  assert.deepEqual(JSON.parse(JSON.stringify(row.findings.aiCatalog)), { present: true, valid: true, path: '/.well-known/ard.json', entries: 1, issues: [] });
  assert.ok(!row.recommendations.some((r) => r.key.startsWith('ai_catalog')));
});

test('geo-analyze accepts the older ai-catalog.json and names the missing fields of an incomplete one', async () => {
  const incomplete = JSON.stringify({ entries: [{ identifier: 'urn:air:example.com:api', displayName: 'Example API', type: 'x', url: 'https://example.com/a', representativeQueries: ['a'] }] });
  const row = await endpoint({ '/.well-known/ai-catalog.json': { body: incomplete, type: 'application/json' } })();
  assert.equal(row.findings.aiCatalog.path, '/.well-known/ai-catalog.json');
  const rec = row.recommendations.find((r) => r.key === 'ai_catalog_invalid');
  assert.match(rec.issue, /1 "representativeQueries" \(2–5 required\)/);
  assert.match(rec.fix, /Also serve it at \/\.well-known\/ard\.json/);
});

test('geo-analyze: llms.txt names an MCP server and there is no manifest → medium, never "optional"', async () => {
  const row = await endpoint({ '/llms.txt': { body: LLMS_WITH_MCP, type: 'text/plain' } })();
  assert.equal(row.findings.aiCatalog.present, false, 'an HTML 200 SPA fallback is not a manifest');
  const rec = row.recommendations.find((r) => r.key === 'ai_catalog_missing');
  assert.equal(rec.priority, 'medium');
  assert.doesNotMatch(`${rec.issue} ${rec.fix}`, /optional/i);
  assert.match(rec.fix, /\/\.well-known\/ard\.json/);
  assert.deepEqual([...row.findings.llms.agentResources], ['[MCP server](https://example.com/mcp): tools for agents']);
});

test('geo-analyze: unnamed controls name both widths and the first tags found', async () => {
  const row = await endpoint({})();
  const rec = row.recommendations.find((r) => r.key === 'control_names');
  assert.match(rec.issue, /same HTML at every screen width/);
  assert.match(rec.fix, /`<button class="nav-toggle">`/);
  assert.match(rec.fix, new RegExp(`${LIGHTHOUSE_WIDTHS.mobile} px.*${LIGHTHOUSE_WIDTHS.desktop} px`));
  assert.equal(row.score_version, 8);
  assert.ok(row.citability_details.top.every((p) => p.signals && typeof p.signals.figures === 'number'));
});
