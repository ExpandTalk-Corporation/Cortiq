-- One price table for every AI cost estimate (agent_model_pricing), with model-version prices, prompt-cache tokens
-- and Claude Haiku 5.5's long-prompt price. Replaces _ai_price_per_mtok, which priced every Opus as Opus 4.1 and
-- every Haiku as Haiku 4.5, and compute_span_cost's exact-id match, which left dated model ids without a price.
-- Prices: Anthropic first-party list prices, USD per 1M tokens, checked 2026-12-10.

ALTER TABLE public.agent_model_pricing
  ADD COLUMN IF NOT EXISTS cache_read_per_1m   numeric(10,4),  -- null = 10 % of the input price
  ADD COLUMN IF NOT EXISTS cache_write_per_1m  numeric(10,4),  -- null = 125 % of the input price
  ADD COLUMN IF NOT EXISTS long_prompt_above   integer,        -- prompts above this many tokens cost the long_ prices
  ADD COLUMN IF NOT EXISTS long_input_per_1m   numeric(10,4),
  ADD COLUMN IF NOT EXISTS long_output_per_1m  numeric(10,4);

INSERT INTO public.agent_model_pricing
  (model_id, provider, input_cost_per_1m, output_cost_per_1m, cache_read_per_1m, long_prompt_above, long_input_per_1m, long_output_per_1m, notes)
VALUES
  ('claude-fable-5-2',          'anthropic',  8.00, 40.00, 0.20, NULL, NULL, NULL, 'Claude Fable 5.2'),
  ('claude-fable-5-1',          'anthropic', 10.00, 50.00, NULL, NULL, NULL, NULL, 'Claude Fable 5.1'),
  ('claude-fable-5',            'anthropic', 10.00, 50.00, NULL, NULL, NULL, NULL, 'Claude Fable 5'),
  ('claude-opus-5-6',           'anthropic',  4.00, 20.00, 0.20, NULL, NULL, NULL, 'Claude Opus 5.6'),
  ('claude-opus-5-5',           'anthropic',  4.00, 20.00, 0.20, NULL, NULL, NULL, 'Claude Opus 5.5'),
  ('claude-opus-5',             'anthropic',  5.00, 25.00, NULL, NULL, NULL, NULL, 'Claude Opus 5'),
  ('claude-opus-4-8',           'anthropic',  5.00, 25.00, NULL, NULL, NULL, NULL, 'Claude Opus 4.8'),
  ('claude-opus-4-7',           'anthropic',  5.00, 25.00, NULL, NULL, NULL, NULL, 'Claude Opus 4.7'),
  ('claude-opus-4-6',           'anthropic',  5.00, 25.00, NULL, NULL, NULL, NULL, 'Claude Opus 4.6'),
  ('claude-opus-4-5',           'anthropic',  5.00, 25.00, NULL, NULL, NULL, NULL, 'Claude Opus 4.5'),
  ('claude-sonnet-5-6',         'anthropic',  2.00, 10.00, 0.10, NULL, NULL, NULL, 'Claude Sonnet 5.6'),
  ('claude-sonnet-5-5',         'anthropic',  2.00, 10.00, 0.10, NULL, NULL, NULL, 'Claude Sonnet 5.5'),
  ('claude-sonnet-5',           'anthropic',  2.00, 10.00, NULL, NULL, NULL, NULL, 'Claude Sonnet 5'),
  ('claude-sonnet-4-6',         'anthropic',  3.00, 15.00, NULL, NULL, NULL, NULL, 'Claude Sonnet 4.6'),
  ('claude-sonnet-4-5',         'anthropic',  3.00, 15.00, NULL, NULL, NULL, NULL, 'Claude Sonnet 4.5'),
  ('claude-haiku-5-5',          'anthropic',  0.10,  0.50, NULL, 100000, 0.50, 2.50, 'Claude Haiku 5.5'),
  ('claude-haiku-4-5',          'anthropic',  1.00,  5.00, NULL, NULL, NULL, NULL, 'Claude Haiku 4.5'),
  ('claude-haiku-4-5-20251001', 'anthropic',  1.00,  5.00, NULL, NULL, NULL, NULL, 'Claude Haiku 4.5 (dated id)')
ON CONFLICT (model_id) DO UPDATE SET
  provider = EXCLUDED.provider, input_cost_per_1m = EXCLUDED.input_cost_per_1m, output_cost_per_1m = EXCLUDED.output_cost_per_1m,
  cache_read_per_1m = EXCLUDED.cache_read_per_1m, long_prompt_above = EXCLUDED.long_prompt_above,
  long_input_per_1m = EXCLUDED.long_input_per_1m, long_output_per_1m = EXCLUDED.long_output_per_1m, notes = EXCLUDED.notes;

-- 'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'anthropic/claude-opus-4.6' and 'gpt-4o-2024-08-06' → the price table's id.
CREATE OR REPLACE FUNCTION public.ai_model_key(p_model text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN k LIKE 'claude-%' THEN replace(k, '.', '-') ELSE k END
  FROM (SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(
          lower(btrim(p_model)),
          '^.*/', ''),
          '^([a-z-]+\.)?anthropic\.', ''),
          '(-v[0-9]+(:[0-9]+)?|\[1m\])$', ''),
          '[-@]([0-9]{8}|[0-9]{4}-[0-9]{2}-[0-9]{2})$', '') AS k) x
$$;

-- USD for one call; null when the model has no price (never a stand-in 0). p_input excludes cached tokens, as the API reports it.
CREATE OR REPLACE FUNCTION public.ai_call_cost(p_model text, p_input bigint, p_output bigint, p_cache_read bigint DEFAULT 0, p_cache_write bigint DEFAULT 0)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT round((
      coalesce(p_input, 0)       * x.in_price
    + coalesce(p_output, 0)      * CASE WHEN x.long THEN x.long_output_per_1m ELSE x.output_cost_per_1m END
    + coalesce(p_cache_read, 0)  * CASE WHEN x.long THEN x.in_price * 0.1  ELSE coalesce(x.cache_read_per_1m,  x.in_price * 0.1)  END
    + coalesce(p_cache_write, 0) * CASE WHEN x.long THEN x.in_price * 1.25 ELSE coalesce(x.cache_write_per_1m, x.in_price * 1.25) END
  ) / 1000000.0, 6)
  FROM (
    SELECT mp.*, l.long, CASE WHEN l.long THEN mp.long_input_per_1m ELSE mp.input_cost_per_1m END AS in_price
    FROM public.agent_model_pricing mp
    CROSS JOIN LATERAL (SELECT coalesce(
      coalesce(p_input, 0) + coalesce(p_cache_read, 0) + coalesce(p_cache_write, 0) > mp.long_prompt_above, false) AS long) l
    WHERE mp.model_id = public.ai_model_key(p_model)
  ) x
$$;

CREATE OR REPLACE FUNCTION public.compute_span_cost(p_model text, p_input_tokens integer, p_output_tokens integer)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.ai_call_cost(p_model, p_input_tokens, p_output_tokens)
$$;

ALTER TABLE public.ai_usage
  ADD COLUMN IF NOT EXISTS cache_read_tokens  integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_write_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS price_known        boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.ai_usage.price_known IS
  'false = the model has no row in agent_model_pricing; est_cost_usd then uses the highest price in the table so the monthly cap still holds.';

-- Dropped, not overloaded: with defaults, a six-argument call would be ambiguous between the two.
DROP FUNCTION IF EXISTS public.record_ai_usage(uuid, uuid, text, text, integer, integer, numeric);
CREATE FUNCTION public.record_ai_usage(
  p_company_id uuid, p_site_id uuid, p_function text, p_model text, p_input_tokens integer, p_output_tokens integer,
  p_est_cost_usd numeric DEFAULT NULL, p_cache_read_tokens integer DEFAULT 0, p_cache_write_tokens integer DEFAULT 0)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_cost numeric := coalesce(p_est_cost_usd,
    public.ai_call_cost(p_model, p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens));
  v_known boolean := v_cost IS NOT NULL;
BEGIN
  IF NOT v_known THEN
    SELECT round((coalesce(p_input_tokens, 0) + coalesce(p_cache_read_tokens, 0) + 1.25 * coalesce(p_cache_write_tokens, 0))
                 * max(mp.input_cost_per_1m) / 1000000.0
               + coalesce(p_output_tokens, 0) * max(mp.output_cost_per_1m) / 1000000.0, 6)
      INTO v_cost FROM public.agent_model_pricing mp;
  END IF;
  INSERT INTO public.ai_usage (company_id, site_id, function_name, model, input_tokens, output_tokens,
                               cache_read_tokens, cache_write_tokens, est_cost_usd, price_known)
  VALUES (p_company_id, p_site_id, p_function, p_model, coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0),
          coalesce(p_cache_read_tokens, 0), coalesce(p_cache_write_tokens, 0), coalesce(v_cost, 0), v_known);
END $$;

DROP FUNCTION IF EXISTS public._ai_price_per_mtok(text);

REVOKE ALL ON FUNCTION public.ai_model_key(text), public.ai_call_cost(text, bigint, bigint, bigint, bigint),
  public.compute_span_cost(text, integer, integer),
  public.record_ai_usage(uuid, uuid, text, text, integer, integer, numeric, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_model_key(text), public.ai_call_cost(text, bigint, bigint, bigint, bigint),
  public.compute_span_cost(text, integer, integer),
  public.record_ai_usage(uuid, uuid, text, text, integer, integer, numeric, integer, integer) TO service_role;

-- Re-estimate what the old price list got wrong. Token counts are the source and stay untouched.
UPDATE public.ai_usage u SET est_cost_usd = c.cost
  FROM (SELECT id, public.ai_call_cost(model, input_tokens, output_tokens) AS cost FROM public.ai_usage) c
 WHERE c.id = u.id AND c.cost IS NOT NULL AND c.cost <> u.est_cost_usd;
UPDATE public.agent_spans s SET estimated_cost_usd = c.cost
  FROM (SELECT id, public.compute_span_cost(gen_ai_request_model, gen_ai_usage_input_tokens, gen_ai_usage_output_tokens) AS cost
          FROM public.agent_spans
         WHERE gen_ai_usage_input_tokens IS NOT NULL OR gen_ai_usage_output_tokens IS NOT NULL) c
 WHERE c.id = s.id AND c.cost IS NOT NULL AND c.cost IS DISTINCT FROM s.estimated_cost_usd;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT company_id, date_trunc('hour', start_time) AS hour FROM public.agent_spans LOOP
    PERFORM public.refresh_agent_hourly_stats(r.company_id, r.hour);
  END LOOP;
END $$;

-- How many model calls in a period have no price, so a cost total can say what it leaves out.
CREATE OR REPLACE FUNCTION public.get_agent_unpriced_calls(p_company_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (model text, calls bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(s.gen_ai_request_model, 'unknown'), count(*)
    FROM public.agent_spans s
   WHERE s.company_id = p_company_id AND p_company_id = (SELECT auth.uid())
     AND s.start_time BETWEEN p_from AND p_to AND s.estimated_cost_usd IS NULL
     AND coalesce(s.gen_ai_usage_input_tokens, 0) + coalesce(s.gen_ai_usage_output_tokens, 0) > 0
   GROUP BY 1 ORDER BY 2 DESC
$$;
REVOKE ALL ON FUNCTION public.get_agent_unpriced_calls(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agent_unpriced_calls(uuid, timestamptz, timestamptz) TO authenticated, service_role;
