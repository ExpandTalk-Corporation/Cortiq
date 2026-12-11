// ai-bot-behavior-analysis: the AI review cites server facts, unknown URLs are stripped, the AI budget
// is checked (fail closed) and usage is recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBotReviewFacts, botReviewEvidence, botReviewErrors, finalizeBotReview, botReviewAllowList, botReviewPrompt,
} from '../../supabase/functions/_shared/bot-review.ts';
import { URL_REMOVED } from '../../supabase/functions/_shared/grounding.ts';
import { loadHandler } from './ts-handler.mjs';

const period = { from: '2026-11-01', to: '2026-11-30' };
const source = {
  name: 'GPTBot', userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)', scanner: null,
  visits: 42, firstSeen: '2026-11-02T10:00:00Z', lastSeen: '2026-11-29T10:00:00Z', countries: { US: 40, unknown: 2 },
  uniquePages: 30, topPages: ['/blog/2026/ai'], peakPerMinute: 12, jsExecuted: 0, webdriver: 0, headless: 3, automation: 0,
};
const assessment = {
  assessed: true, scoredVisits: 42, score: 31.6, level: 'Medium',
  indicators: { rapidFireRequests: 10, ipConcentration: 95.2, urlScanningPattern: 20, automationScore: 0, headlessRatio: 7.1 },
};

test('bot review facts cover the score, the indicators and each source, with no digits in labels', () => {
  const facts = buildBotReviewFacts([source], assessment, period);
  assert.equal(facts[0].value, 32);
  assert.ok(facts.some((f) => f.label === 'GPTBot: visits' && f.value === 42));
  assert.ok(facts.some((f) => f.label === 'GPTBot: visits from a headless browser' && f.value === 3));
  assert.ok(!facts.some((f) => f.label.includes('webdriver')), 'zero signals are left out');
  for (const f of facts) assert.doesNotMatch(f.label, /\d/);
});

test('bot review evidence carries no counts, timestamps or IPs', () => {
  const [e] = botReviewEvidence([{ ...source, ip: '1.2.3.4' }]);
  assert.deepEqual(Object.keys(e).sort(), ['countries', 'knownScanner', 'name', 'topPages', 'userAgent']);
  assert.deepEqual(e.countries, ['US', 'unknown']);
  const prompt = botReviewPrompt('Medium', buildBotReviewFacts([source], assessment, period), [e]);
  assert.match(prompt, /\{\{mN\}\}/);
  assert.doesNotMatch(prompt, /2026-11-02T/);
});

test('bot review: bare numbers are errors, cited facts pass and render, invented URLs are stripped', () => {
  const facts = buildBotReviewFacts([source], assessment, period);
  const visits = facts.find((f) => f.label === 'GPTBot: visits').id;
  const bad = { summary: 'GPTBot made 42 visits.', findings: [], actions: [] };
  assert.match(botReviewErrors(bad, facts)[0], /^summary: number "42"/);
  assert.equal(finalizeBotReview(bad, facts, botReviewAllowList([], null)).review, null);

  const good = {
    summary: `GPTBot made {{${visits}}} visits; see https://openai.com/gptbot and https://evil.example.net/x.`,
    findings: [{ title: 'Headless', detail: 'GPTBot ran 3 headless visits.' }, { title: 'Crawl', detail: `{{${visits}}} visits.` }],
    actions: ['Nothing to do.'],
  };
  assert.equal(botReviewErrors(good, facts).length, 1);
  const allow = botReviewAllowList(botReviewEvidence([source]), 'https://example.se');
  const { review, dropped } = finalizeBotReview(good, facts, allow);
  assert.match(review.summary, /GPTBot made 42 visits; see https:\/\/openai\.com\/gptbot and /);
  assert.ok(review.summary.includes(URL_REMOVED));
  assert.deepEqual(review.removedUrls, ['https://evil.example.net/x']);
  assert.deepEqual(review.findings.map((f) => f.title), ['Crawl']);
  assert.equal(dropped.length, 1);
  assert.deepEqual(review.factIds, [visits]);
});

// --- handler ----------------------------------------------------------------------------------------------

const siteId = '11111111-1111-4111-8111-111111111111';
const trafficRows = Array.from({ length: 25 }, (_, i) => ({
  id: `t${i}`, bot_name: 'GPTBot', bot_type: 'ai', user_agent: 'GPTBot', url: `https://example.se/p${i}`,
  ip_address: `10.0.0.${i}`, country_code: 'US', js_executed: false, detected_at: new Date(Date.UTC(2026, 10, 2, 10, i)).toISOString(),
}));

function endpoint({ budget = { data: true, error: null }, reply } = {}) {
  const calls = { anthropic: 0, rpc: [], inserts: [] };
  const query = (table) => {
    const q = {
      select() { return q; }, eq() { return q; }, gte() { return q; }, lt() { return q; }, order() { return q; }, in() { return q; },
      limit: async () => ({ data: table === 'ai_bot_traffic' ? trafficRows : [], error: null }),
      maybeSingle: async () => ({ data: { id: siteId, url: 'https://example.se', company_id: 'u1' }, error: null }),
      insert: async (row) => { calls.inserts.push({ table, row }); return { error: null }; },
      then: (resolve) => resolve({ data: [], error: null }),
    };
    return q;
  };
  const service = {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    from: query,
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      if (name === 'check_ai_budget') { if (budget instanceof Error) throw budget; return budget; }
      return { data: null, error: null };
    },
  };
  const handler = loadHandler(new URL('../../supabase/functions/ai-bot-behavior-analysis/index.ts', import.meta.url), {
    env: { SUPABASE_URL: 'https://x.invalid', SUPABASE_SERVICE_ROLE_KEY: 'service', ANTHROPIC_API_KEY: 'k' },
    fetch: async () => {
      calls.anthropic++;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: reply ?? '{"summary":"Nothing to do.","findings":[],"actions":[]}' }], usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
    },
    mocks: {
      '_shared/supabase.ts': { createClient: () => service },
      'deno.land/std@0.168.0/http/server.ts': { serve: (fn) => { globalThis.__botHandler = fn; } },
    },
  });
  return { handler: handler ?? globalThis.__botHandler, calls };
}

const request = () => new Request('https://x.invalid/fn', {
  method: 'POST', headers: { Authorization: 'Bearer t' },
  body: JSON.stringify({ siteId, startDate: '2026-11-01', endDate: '2026-11-30' }),
});

for (const [label, budget] of [
  ['an exhausted budget', { data: false, error: null }],
  ['a budget RPC error', { data: null, error: { message: 'down' } }],
  ['a thrown budget RPC', new Error('network')],
]) {
  test(`ai-bot-behavior-analysis makes no AI call on ${label}`, async () => {
    const { handler, calls } = endpoint({ budget });
    const body = await (await handler(request())).json();
    assert.equal(calls.anthropic, 0);
    assert.equal(body.review, null);
    assert.ok(body.reviewError);
    assert.ok(!calls.rpc.some((c) => c.name === 'record_ai_usage'));
  });
}

test('ai-bot-behavior-analysis records AI usage against the site owner and returns a grounded review', async () => {
  const { handler, calls } = endpoint();
  const body = await (await handler(request())).json();
  assert.equal(calls.anthropic, 1);
  assert.equal(body.review.summary, 'Nothing to do.');
  const usage = calls.rpc.find((c) => c.name === 'record_ai_usage');
  assert.equal(usage.args.p_company_id, 'u1');
  assert.equal(usage.args.p_function, 'ai-bot-behavior-analysis');
  assert.equal(usage.args.p_input_tokens, 100);
});

test('ai-bot-behavior-analysis retries once, then drops a review with bare numbers', async () => {
  const { handler, calls } = endpoint({ reply: '{"summary":"GPTBot made 25 visits.","findings":[],"actions":[]}' });
  const body = await (await handler(request())).json();
  assert.equal(calls.anthropic, 2);
  assert.equal(body.review, null);
  assert.match(body.reviewError, /dropped/);
  const stored = JSON.parse(calls.inserts.find((i) => i.table === 'ai_bot_analysis').row.ai_analysis);
  assert.equal(stored.dropped.length, 1);
});
