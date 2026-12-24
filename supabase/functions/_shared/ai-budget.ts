// The company's monthly AI cost cap (check_ai_budget / record_ai_usage, service role only). The check
// fails CLOSED: an RPC error or any answer other than true means no paid call.

import type { ClaudeUsage } from './claude.ts';

interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

export const AI_BUDGET_REACHED = 'Monthly AI budget reached for this account. Raise the cap in Settings or try again next month.';
export const AI_BUDGET_UNAVAILABLE = 'The AI budget could not be checked, so no AI call was made. Try again shortly.';

export type BudgetCheck = { ok: true } | { ok: false; reason: 'budget_reached' | 'budget_check_failed'; message: string };

export async function checkAiBudget(client: RpcClient, companyId: string | null | undefined): Promise<BudgetCheck> {
  if (!companyId) return { ok: false, reason: 'budget_check_failed', message: AI_BUDGET_UNAVAILABLE };
  try {
    const { data, error } = await client.rpc('check_ai_budget', { p_company_id: companyId });
    if (error) {
      console.error('check_ai_budget failed', error);
      return { ok: false, reason: 'budget_check_failed', message: AI_BUDGET_UNAVAILABLE };
    }
    return data === true ? { ok: true } : { ok: false, reason: 'budget_reached', message: AI_BUDGET_REACHED };
  } catch (err) {
    console.error('check_ai_budget threw', err);
    return { ok: false, reason: 'budget_check_failed', message: AI_BUDGET_UNAVAILABLE };
  }
}

/** Best effort: a failed write is logged, never thrown, so it cannot turn a finished answer into an error. */
export async function recordAiUsage(client: RpcClient, usage: {
  companyId: string; siteId: string | null; fn: string; model: string; tokens: ClaudeUsage;
}): Promise<void> {
  const t = usage.tokens;
  if (!t.input && !t.output && !t.cacheRead && !t.cacheWrite) return;
  try {
    const { error } = await client.rpc('record_ai_usage', {
      p_company_id: usage.companyId,
      p_site_id: usage.siteId,
      p_function: usage.fn,
      p_model: usage.model,
      p_input_tokens: t.input,
      p_output_tokens: t.output,
      p_cache_read_tokens: t.cacheRead,
      p_cache_write_tokens: t.cacheWrite,
    });
    if (error) console.error('record_ai_usage failed', error);
  } catch (err) {
    console.error('record_ai_usage threw', err);
  }
}
