// geo-analyze: the AI budget check fails closed, AI errors are reported instead of swallowed, and the AI
// note may only carry the audit's own figures as {{mN}} facts and the page's own URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeoFacts, geoLiterals, geoNoteErrors, finalizeGeoNote, geoPrompt,
} from '../../supabase/functions/_shared/geo/citability-review.ts';
import { URL_REMOVED } from '../../supabase/functions/_shared/grounding.ts';
import { loadHandler } from './ts-handler.mjs';
import { sealSecret } from '../../supabase/functions/_shared/sealed-secret.ts';

const sealKey = Buffer.alloc(32, 7).toString('base64');
const sealedKey = await sealSecret('byok', 'anthropic-api-key', sealKey);

const page = {
  url: 'https://example.se/guide', title: 'Top 10 tools 2026', h1s: ['Top 10 tools 2026'], h2s: ['Step 1'],
  metaDescription: 'A guide', wordCount: 812, schemaTypes: ['Article'],
  citability: { score: 47, passages: 6, optimalLengthPassages: 1 },
  scores: { overall: 61, content: 70, technical: 80, schema: 50, crawlers: 90, freshness: 40 },
};

test('geo note: page literals may be quoted, other bare numbers are errors, facts render', () => {
  const facts = buildGeoFacts(page, '2026-12-05');
  for (const f of facts) assert.doesNotMatch(f.label, /\d/);
  const lits = geoLiterals(page);
  assert.deepEqual(geoNoteErrors('The title "Top 10 tools 2026" is clear and it has {{m1}} words.', facts, lits), []);
  assert.match(geoNoteErrors('It has 812 words.', facts, lits)[0], /number "812"/);
  assert.match(geoNoteErrors('See {{m99}}.', facts, lits)[0], /unknown fact/);
  const out = finalizeGeoNote('It has {{m1}} words; compare https://competitor.example.com and https://example.se/guide.', facts, page.url);
  assert.ok(out.text.startsWith('It has 812 words; compare '));
  assert.ok(out.text.includes(URL_REMOVED));
  assert.ok(out.text.includes('https://example.se/guide'));
  assert.deepEqual(out.factIds, ['m1']);
  assert.match(geoPrompt(page, facts), /\{\{mN\}\}/);
  assert.doesNotMatch(geoPrompt(page, facts), /^\d\. /m, 'no numbered list for the model to copy');
});

const siteId = '11111111-1111-4111-8111-111111111111';
const html = '<html><head><title>Guide</title></head><body><h1>Guide</h1><p>' + 'word '.repeat(400) + '</p></body></html>';

function endpoint({ budget = { data: true, error: null }, replies = ['A clear page with {{m1}} words.'], aiStatus = 200, pageHtml = html } = {}) {
  const calls = { anthropic: 0, rpc: [], inserts: [] };
  const queue = [...replies];
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; },
      maybeSingle: async () => {
        if (table === 'sites') return { data: { id: siteId, url: 'https://example.se', company_id: 'u1' }, error: null };
        if (table === 'company_secrets') return { data: { anthropic_api_key_sealed: sealedKey, anthropic_api_key_last4: null, ai_model: 'claude-x' }, error: null };
        return { data: null, error: null };
      },
      insert(row) { calls.inserts.push({ table, row }); return q; },
      single: async () => ({ data: { ...calls.inserts.at(-1)?.row, id: 'a1' }, error: null }),
    };
    return q;
  };
  const service = {
    from: query,
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      if (name === 'check_ai_budget') { if (budget instanceof Error) throw budget; return budget; }
      return { data: null, error: null };
    },
  };
  const userClient = { auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } };
  const page = (body, status = 200, type = 'text/html') => ({ status, body, headers: new Headers({ 'content-type': type }) });
  const handler = loadHandler(new URL('../../supabase/functions/geo-analyze/index.ts', import.meta.url), {
    env: { SUPABASE_URL: 'https://x.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon', SECRETS_SEAL_KEY: sealKey },
    fetch: async () => {
      calls.anthropic++;
      if (aiStatus !== 200) return new Response('{}', { status: aiStatus });
      const text = queue.length > 1 ? queue.shift() : queue[0];
      return new Response(JSON.stringify({ content: [{ type: 'text', text }], usage: { input_tokens: 50, output_tokens: 10 } }), { status: 200 });
    },
    mocks: {
      '_shared/supabase.ts': { createClient: (_u, key) => (key === 'service' ? service : userClient) },
      '_shared/safe-fetch.ts': { safeFetch: async (url) => (url.endsWith('/guide') ? page(pageHtml) : page('', 404, 'text/plain')) },
      'deno.land/std@0.168.0/http/server.ts': { serve: (fn) => { globalThis.__geoHandler = fn; } },
    },
  });
  return { handler: handler ?? globalThis.__geoHandler, calls };
}

const request = () => new Request('https://x.invalid/fn', {
  method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ siteId, url: 'https://example.se/guide' }),
});

for (const [label, budget, status] of [
  ['an exhausted budget', { data: false, error: null }, 'budget_reached'],
  ['a budget RPC error', { data: null, error: { message: 'down' } }, 'budget_check_failed'],
  ['a thrown budget RPC', new Error('network'), 'budget_check_failed'],
]) {
  test(`geo-analyze budget fails closed on ${label}: no AI call, the audit still completes and says why`, async () => {
    const { handler, calls } = endpoint({ budget });
    const body = await (await handler(request())).json();
    assert.equal(body.success, true);
    assert.equal(calls.anthropic, 0);
    assert.equal(body.ai.status, status);
    assert.ok(body.ai.error);
    assert.equal(calls.inserts.find((i) => i.table === 'geo_audits').row.citability_analysis, null);
    assert.ok(!calls.rpc.some((c) => c.name === 'record_ai_usage'));
  });
}

test('geo-analyze reports an AI provider error instead of swallowing it', async () => {
  const { handler, calls } = endpoint({ aiStatus: 529 });
  const body = await (await handler(request())).json();
  assert.equal(calls.anthropic, 1);
  assert.equal(body.ai.status, 'error');
  assert.match(body.ai.error, /overloaded/);
});

test('geo-analyze stores a grounded note and records usage', async () => {
  const { handler, calls } = endpoint();
  const body = await (await handler(request())).json();
  assert.equal(body.ai.status, 'ok');
  assert.match(calls.inserts.find((i) => i.table === 'geo_audits').row.citability_analysis, /^A clear page with [\d,]+ words\.$/);
  assert.equal(calls.rpc.find((c) => c.name === 'record_ai_usage').args.p_input_tokens, 50);
});

test('geo-analyze retries once, then drops a note with invented numbers', async () => {
  const { handler, calls } = endpoint({ replies: ['Pages like this get cited 73% of the time.'] });
  const body = await (await handler(request())).json();
  assert.equal(calls.anthropic, 2);
  assert.equal(body.ai.status, 'dropped');
  assert.equal(calls.inserts.find((i) => i.table === 'geo_audits').row.citability_analysis, null);
  assert.equal(calls.rpc.find((c) => c.name === 'record_ai_usage').args.p_input_tokens, 100);
});

test('geo-analyze v6: every rec has a key, a soft-404 ai-catalog counts as missing, an unknown language is left out', async () => {
  const { handler, calls } = endpoint();
  await (await handler(request())).json();
  const row = calls.inserts.find((i) => i.table === 'geo_audits').row;
  assert.equal(row.score_version, 8);
  assert.match(row.findings.auditScope, /^Scope: one URL audited \(/);
  assert.equal(typeof row.findings.noscriptWords, 'number');
  assert.ok(row.recommendations.every((r) => typeof r.key === 'string' && r.key.length > 0));
  assert.equal(row.findings.aiCatalog.present, false);
  // The UA probe is stored with the audit; with every bot answered like the baseline it suggests nothing.
  assert.equal(row.findings.uaProbe.results.length, 8);
  assert.ok(row.findings.uaProbe.results.every((r) => r.status === 'allowed'));
  assert.ok(!row.recommendations.some((r) => r.key === 'ua_probe_blocked'));
  assert.ok(row.recommendations.some((r) => r.key === 'ai_catalog_missing'));
  // "word word …" is no language: citability is unreliable and gets the manual-check rec, not a rewrite.
  assert.equal(row.citability_details.reliable, false);
  assert.ok(row.recommendations.some((r) => r.key === 'citability_unsupported_language'));
  assert.ok(!row.recommendations.some((r) => r.key === 'citability_low'));
});

test('geo-analyze scores a pretty-printed @graph JSON-LD block (Organization, SoftwareApplication, WebSite)', async () => {
  // Synthetic copy of a common shape: one multi-line block, types only inside "@graph", nested typed values.
  const graph = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', '@id': 'https://example.com/#organization', name: 'Example', logo: { '@type': 'ImageObject', url: 'https://example.com/logo.png' } },
      { '@type': 'SoftwareApplication', name: 'Example App', offers: { '@type': 'Offer', url: 'https://example.com/pricing' } },
      { '@type': 'WebSite', '@id': 'https://example.com/#website', url: 'https://example.com' },
    ],
  }, null, 2);
  const pageHtml = html.replace('</head>', `\n  <script type="application/ld+json">\n  ${graph}\n  </script>\n</head>`);
  const { handler, calls } = endpoint({ pageHtml });
  await (await handler(request())).json();
  const row = calls.inserts.find((i) => i.table === 'geo_audits').row;
  assert.deepEqual([...row.schema_types], ['Organization', 'SoftwareApplication', 'WebSite']);
  assert.ok(row.schema_score >= 85, `schema score ${row.schema_score}`);
  assert.ok(!row.recommendations.some((r) => r.key === 'schema_missing' || r.key === 'schema_no_content_type'));
});
