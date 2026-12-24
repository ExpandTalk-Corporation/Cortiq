-- tests/foundation/ai-prices.sql — run in an ephemeral PGlite instance; everything rolls back.
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.companies (id uuid PRIMARY KEY);
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.tracking_events (company_id uuid, session_id text, event_type text, created_at timestamptz);
CREATE TABLE public.behavioral_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, alert_type text, alert_name text, alert_description text,
  severity text, threshold_config jsonb, is_active boolean, notification_settings jsonb);
CREATE TABLE public.bot_catalog (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, display_name text, category text,
  ua_patterns text[], description text, vendor text);
\ir ../../supabase/migrations/20261030000002_restore_agent_telemetry_and_cyber.sql
CREATE TABLE public.ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid, function_name text, model text,
  input_tokens integer NOT NULL DEFAULT 0, output_tokens integer NOT NULL DEFAULT 0,
  est_cost_usd numeric(10,6) NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION public._ai_price_per_mtok(p_model text) RETURNS TABLE (in_price numeric, out_price numeric) LANGUAGE sql AS $$ SELECT 15.0, 75.0 $$;
INSERT INTO companies VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
INSERT INTO ai_usage (company_id, model, input_tokens, output_tokens, est_cost_usd)
  VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'claude-opus-4-8', 1000000, 0, 15);
\ir ../../supabase/migrations/20261231200037_ai_prices_and_usage.sql

DO $$
DECLARE a uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; u public.ai_usage;
BEGIN
  ASSERT public.ai_call_cost('claude-opus-5-6', 1000000, 1000000) = 24, 'Opus 5.6 is 4/20';
  ASSERT public.ai_call_cost('claude-opus-4-8', 1000000, 1000000) = 30, 'Opus 4.8 is 5/25, not 15/75';
  ASSERT public.ai_call_cost('claude-haiku-5-5', 100000, 0) = 0.01, 'short prompt price';
  ASSERT public.ai_call_cost('claude-haiku-5-5', 200000, 0) = 0.1, 'long prompt price';
  ASSERT public.ai_call_cost('claude-opus-5-6', 0, 0, 1000000, 1000000) = 5.2, 'cache read 0.20 + cache write 5.00';
  ASSERT public.ai_call_cost('us.anthropic.claude-haiku-4-5-20251001-v1:0', 1000000, 0) = 1, 'provider prefix and date';
  ASSERT public.ai_call_cost('anthropic/claude-opus-4.6', 1000000, 0) = 5, 'router spelling';
  ASSERT public.ai_call_cost('some-new-model', 1000, 1000) IS NULL, 'unknown is null, never 0';
  ASSERT (SELECT est_cost_usd FROM public.ai_usage) = 5, 'old rows are re-estimated';

  PERFORM public.record_ai_usage(p_company_id => a, p_site_id => NULL, p_function => 'f', p_model => 'claude-opus-5-6',
    p_input_tokens => 1000000, p_output_tokens => 0);
  SELECT * INTO u FROM public.ai_usage WHERE model = 'claude-opus-5-6';
  ASSERT u.est_cost_usd = 4 AND u.price_known, 'six-argument call still works';
  PERFORM public.record_ai_usage(p_company_id => a, p_site_id => NULL, p_function => 'f', p_model => 'some-new-model',
    p_input_tokens => 1000000, p_output_tokens => 0);
  SELECT * INTO u FROM public.ai_usage WHERE model = 'some-new-model';
  ASSERT u.est_cost_usd >= 10 AND NOT u.price_known, 'an unpriced model counts at the highest price, so the cap holds';

  INSERT INTO public.agent_spans (company_id, trace_id, span_id, span_name, status_code, start_time, end_time,
    gen_ai_request_model, gen_ai_operation_name, gen_ai_usage_input_tokens, gen_ai_usage_output_tokens)
  VALUES (a, 't', 's', 'chat', 'OK', now(), now(), 'some-new-model', 'chat', 10, 10);
  PERFORM set_config('request.jwt.claim.sub', a::text, true);
  ASSERT (SELECT calls FROM public.get_agent_unpriced_calls(a, now() - interval '1 day', now() + interval '1 day')) = 1, 'unpriced calls are listed';
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  ASSERT NOT EXISTS (SELECT 1 FROM public.get_agent_unpriced_calls(a, now() - interval '1 day', now() + interval '1 day')), 'owner only';
  ASSERT NOT has_function_privilege('authenticated', 'public.record_ai_usage(uuid,uuid,text,text,integer,integer,numeric,integer,integer)', 'EXECUTE'), 'service only';
END $$;
ROLLBACK;
