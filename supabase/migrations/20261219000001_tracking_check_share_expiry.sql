-- Share links must expire (spec 2026-12-02 §11.8, AC28): open-ended or longer links are cut to 90 days from now.
UPDATE public.tracking_check_runs
   SET share_expires_at = LEAST(COALESCE(share_expires_at, now() + interval '90 days'), now() + interval '90 days')
 WHERE share_token IS NOT NULL;

ALTER TABLE public.tracking_check_runs
  ADD CONSTRAINT tracking_check_runs_share_expiry CHECK (share_token IS NULL OR share_expires_at IS NOT NULL);
