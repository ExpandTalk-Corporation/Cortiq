// The one place that builds a Claude Messages API request: which parameters a model accepts, the refusal fallback,
// token counting (cached tokens included, or the cost is understated) and errors a user can act on.

export interface ClaudeUsage { input: number; output: number; cacheRead: number; cacheWrite: number }
export const newUsage = (): ClaudeUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

// deno-lint-ignore no-explicit-any
type Json = any;
export interface ClaudeReply { content: Json[]; stop_reason: string; usage?: Json }

export class ClaudeError extends Error {
  readonly kind: 'http' | 'refusal';
  readonly status: number | null;
  constructor(kind: 'http' | 'refusal', status: number | null, message: string) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

/** Models that take output_config.effort. Older ones answer 400 to it. */
const takesEffort = (model: string) => /^claude-(fable-5|mythos-5|opus-5|opus-4-[5678]|sonnet-5|sonnet-4-6|haiku-5)/.test(model);
/** Models with server-side fallback for a safety refusal. Haiku has none. */
const takesFallback = (model: string) => /^claude-(fable-5|opus-5|sonnet-5-[56])/.test(model);

const HTTP_MESSAGES: Record<number, string> = {
  401: 'The Anthropic API key was rejected. Check the key in Settings → Integrations.',
  403: 'The Anthropic API key has no access to this model.',
  404: 'The chosen Claude model does not exist or is not available to this key.',
  413: 'The question and its data are too large. Ask about a shorter period.',
  429: 'Anthropic is rate limiting this key. Try again in a minute.',
  529: 'Anthropic is overloaded right now. Try again in a minute.',
};

export async function callClaude(opts: {
  apiKey: string; model: string; messages: Json[]; maxTokens: number; effort: 'low' | 'medium' | 'high';
  system?: Json; tools?: Json[]; usage: ClaudeUsage;
  send?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<ClaudeReply> {
  const fallback = takesFallback(opts.model);
  const res = await (opts.send ?? fetch)('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
      ...(fallback && { 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
    },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: opts.maxTokens,
      ...(takesEffort(opts.model) && { output_config: { effort: opts.effort } }),
      ...(fallback && { fallbacks: 'default' }),
      ...(opts.system && { system: opts.system }),
      ...(opts.tools && { tools: opts.tools }),
      messages: opts.messages,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('Claude API error', res.status, detail.slice(0, 500));
    // Claude Opus 5.6 needs 30-day retention; an account under zero data retention gets a 400 that says so.
    const retention = res.status === 400 && /retention/i.test(detail);
    throw new ClaudeError('http', res.status, retention
      ? 'This Claude model needs 30-day data retention in your Anthropic account. Choose claude-opus-5-5 instead, or change the setting at Anthropic.'
      : HTTP_MESSAGES[res.status] ?? `AI provider unavailable (${res.status})`);
  }
  const reply = await res.json() as ClaudeReply;
  opts.usage.input += reply.usage?.input_tokens ?? 0;
  opts.usage.output += reply.usage?.output_tokens ?? 0;
  opts.usage.cacheRead += reply.usage?.cache_read_input_tokens ?? 0;
  opts.usage.cacheWrite += reply.usage?.cache_creation_input_tokens ?? 0;
  if (reply.stop_reason === 'refusal') throw new ClaudeError('refusal', null, 'AI provider declined the request');
  return reply;
}

/** The reply's text. Blocks are picked by type: a reply can begin with thinking blocks. */
export const replyText = (reply: ClaudeReply): string =>
  (reply.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
