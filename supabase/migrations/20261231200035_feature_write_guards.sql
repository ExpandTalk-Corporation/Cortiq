-- Write guards for two tables the dashboard is about to use again.
--
-- waitlist: the public form (Pricing) may still submit a request, but only as a new one. The old
-- `WITH CHECK (true)` let an anonymous caller insert a row already marked approved or reviewed.
-- Only platform admins change status (policy from 20261220000001).
--
-- webhook_deliveries: the delivery log is written by the server-side sender (service role). The old
-- FOR ALL owner policy let a signed-in owner insert or edit log rows from the browser, so the history
-- shown in the UI could be forged. Owners keep read access.

DROP POLICY IF EXISTS "Anyone can submit to waitlist" ON public.waitlist;
CREATE POLICY "Anyone can submit to waitlist" ON public.waitlist
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    status = 'pending'
    AND reviewed_at IS NULL
    AND reviewed_by IS NULL
    AND notes IS NULL
    AND length(email) <= 320
    AND coalesce(length(name), 0) <= 200
    AND coalesce(length(company), 0) <= 200
    AND coalesce(length(phone), 0) <= 50
    AND coalesce(length(message), 0) <= 5000
  );

DROP POLICY IF EXISTS "webhook_deliveries_owner" ON public.webhook_deliveries;
DROP POLICY IF EXISTS "webhook_deliveries_owner_read" ON public.webhook_deliveries;
CREATE POLICY "webhook_deliveries_owner_read" ON public.webhook_deliveries
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.webhook_deliveries FROM anon, authenticated;
