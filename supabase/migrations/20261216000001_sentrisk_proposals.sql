-- SentriSK proposal queue for cortiq.se (from @sentrisk/site-adapter 0.2.0 templates/sentrisk_proposals.sql).
-- The sentrisk-ci Edge Function runs in writeMode 'queue': SentriSK's title/description suggestions for
-- the marketing pages land here and are never applied automatically. A human copies an accepted one into
-- src/marketing-routes.ts and sets status = 'applied' (or 'rejected').
CREATE TABLE IF NOT EXISTS public.sentrisk_proposals (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id        TEXT NOT NULL,
  lang           TEXT NOT NULL,
  fields         JSONB NOT NULL,
  original       JSONB NOT NULL,
  enhancement_id TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_sentrisk_proposals_status ON public.sentrisk_proposals (status, created_at DESC);
ALTER TABLE public.sentrisk_proposals ENABLE ROW LEVEL SECURITY;
-- No policies and no grants: only the service role (the sentrisk-ci function) reads or writes.
REVOKE ALL ON public.sentrisk_proposals FROM anon, authenticated;

-- Rollback:
-- DROP TABLE IF EXISTS public.sentrisk_proposals;
