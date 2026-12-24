// generate-dashboard-insights must use Claude (Anthropic is the listed sub-processor), not OpenAI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { callClaude, newUsage, replyText } from '../../supabase/functions/_shared/claude.ts';
import { DEFAULT_CLAUDE_MODEL, FAST_CLAUDE_MODEL } from '../../supabase/functions/_shared/ai-model.ts';

const src = readFileSync(new URL('../../supabase/functions/generate-dashboard-insights/index.ts', import.meta.url), 'utf8');

test('no OpenAI endpoint, key or model remains', () => {
  for (const banned of ['api.openai.com', 'OPENAI_API_KEY', 'gpt-4o', 'choices[0]']) {
    assert.ok(!src.includes(banned), `must not reference ${banned}`);
  }
});

test('the Claude request: documented headers, no sampling parameters, refusal fallback only where it exists', async () => {
  const requests = [];
  const reply = { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Hi' }], stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 } };
  const send = async (url, init) => { requests.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return Response.json(reply); };
  const usage = newUsage();
  const call = (model) => callClaude({ apiKey: 'k', model, messages: [{ role: 'user', content: 'x' }], maxTokens: 100, effort: 'low', usage, send });
  assert.equal(replyText(await call(DEFAULT_CLAUDE_MODEL)), 'Hi');
  await call(FAST_CLAUDE_MODEL);
  const [opus, haiku] = requests;
  assert.equal(opus.url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual([opus.headers['x-api-key'], opus.headers['anthropic-version']], ['k', '2023-06-01']);
  for (const { body } of requests) for (const p of ['temperature', 'top_p', 'top_k', 'thinking']) assert.ok(!(p in body), p);
  assert.deepEqual([opus.body.fallbacks, haiku.body.fallbacks], ['default', undefined]);
  assert.deepEqual(usage, { input: 20, output: 10, cacheRead: 200, cacheWrite: 14 }, 'cached tokens are counted, or the cost is too low');
});

test('a refusal and an HTTP error become errors a user can act on', async () => {
  const call = (res) => callClaude({ apiKey: 'k', model: DEFAULT_CLAUDE_MODEL, messages: [], maxTokens: 1, effort: 'low', usage: newUsage(), send: async () => res });
  await assert.rejects(call(Response.json({ content: [], stop_reason: 'refusal' })), { kind: 'refusal' });
  await assert.rejects(call(new Response('{}', { status: 401 })), /API key was rejected/);
  await assert.rejects(call(new Response('data retention must be enabled', { status: 400 })), /claude-opus-5-5/);
});

test('the insights function goes through callClaude with its own key', () => {
  assert.ok(src.includes('callClaude(') && src.includes("Deno.env.get('ANTHROPIC_API_KEY')"));
});

test('only URL paths, never query strings, reach the model', () => {
  assert.ok(src.includes('new URL(page.url') && src.includes('.pathname'));
});
