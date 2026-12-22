-- Outgoing webhooks: endpoints stay in notification_channels (channel = 'webhook', config = {"url": ...} only).
-- Only the `webhooks` Edge Function (service role) creates or changes them; the signing secret is sealed in
-- webhook_secrets, which neither anon nor authenticated can read. Owners can still read and delete their rows.
-- Sender: _shared/webhook-send.ts (https only, SSRF-checked, 5 s timeout, no redirects).

CREATE TABLE IF NOT EXISTS public.webhook_secrets (
  channel_id    uuid        PRIMARY KEY REFERENCES public.notification_channels(id) ON DELETE CASCADE,
  secret_sealed text        NOT NULL CHECK (secret_sealed LIKE 'v1:%'),
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.webhook_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.webhook_secrets FROM anon, authenticated;

-- Secrets the old browser form stored in plain text: removed, and the endpoint paused until a new one is made.
UPDATE public.notification_channels
   SET config = config - 'secret', is_active = false
 WHERE channel = 'webhook' AND config ? 'secret';

ALTER TABLE public.notification_channels DROP CONSTRAINT IF EXISTS notification_channels_webhook_config_check;
ALTER TABLE public.notification_channels ADD CONSTRAINT notification_channels_webhook_config_check
  CHECK (channel <> 'webhook' OR (
    (config - 'url') = '{}'::jsonb
    AND jsonb_typeof(config -> 'url') = 'string'
    AND length(config ->> 'url') <= 2048
    AND config ->> 'url' LIKE 'https://%'
  )) NOT VALID;

-- Browser writes of webhook rows are refused (the function validates the URL and makes the secret).
DROP POLICY IF EXISTS "notification_channels_no_browser_webhook_insert" ON public.notification_channels;
CREATE POLICY "notification_channels_no_browser_webhook_insert" ON public.notification_channels
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (channel <> 'webhook');
DROP POLICY IF EXISTS "notification_channels_no_browser_webhook_update" ON public.notification_channels;
CREATE POLICY "notification_channels_no_browser_webhook_update" ON public.notification_channels
  AS RESTRICTIVE FOR UPDATE TO anon, authenticated
  USING (channel <> 'webhook')
  WITH CHECK (channel <> 'webhook');

-- Delivery log: a short error code instead of the receiver's response body.
ALTER TABLE public.webhook_deliveries ADD COLUMN IF NOT EXISTS error text;
UPDATE public.webhook_deliveries SET response_body = NULL WHERE response_body IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_deliveries_delivered_idx ON public.webhook_deliveries (delivered_at);

-- Uptime alerts go to webhooks independently of email (Resend may not be set up).
ALTER TABLE public.uptime_alerts
  ADD COLUMN IF NOT EXISTS opened_webhook_at   timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_webhook_at timestamptz;

-- Alerts that still need a webhook: opened, or resolved after the opening went out. Only sites with an
-- active webhook endpoint, so adding an endpoint later sends the alerts that are open at that time.
CREATE OR REPLACE FUNCTION public.uptime_alerts_to_webhook()
RETURNS SETOF public.uptime_alerts
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.* FROM public.uptime_alerts a
   WHERE EXISTS (SELECT 1 FROM public.notification_channels c
                  WHERE c.site_id = a.site_id AND c.channel = 'webhook' AND c.is_active)
     AND ((a.resolved_at IS NULL AND a.opened_webhook_at IS NULL)
       OR (a.resolved_at IS NOT NULL AND a.opened_webhook_at IS NOT NULL AND a.resolved_webhook_at IS NULL))
   ORDER BY a.site_id, a.opened_at
$$;
REVOKE ALL ON FUNCTION public.uptime_alerts_to_webhook() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.uptime_alerts_to_webhook() TO service_role;

-- Delivery log kept 30 days.
CREATE OR REPLACE FUNCTION public.webhook_deliveries_retention()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.webhook_deliveries WHERE delivered_at < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.webhook_deliveries_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webhook_deliveries_retention() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('webhook-deliveries-retention', '35 4 * * *', 'SELECT public.webhook_deliveries_retention()');
  END IF;
END $$;
