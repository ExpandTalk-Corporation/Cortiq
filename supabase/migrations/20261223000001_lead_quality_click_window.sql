-- Lead-quality loop: Google Ads accepts an uploaded click conversion only up to 90 days after the
-- click. A HubSpot grade that arrives later can never count, so google-ads-quality-upload marks
-- such a row 'skipped_click_expired' instead of sending it (Google would reject it and the whole
-- batch would be marked failed). The conversion time is the click time's upper bound: the gclid is
-- kept in sessionStorage, so the form is sent in the same tab session as the click.
--
-- get_lead_quality_pipeline gains time-to-grade (conversion → HubSpot grade) and the expired count,
-- both over leads graded in the period, since a late grade belongs to a conversion older than it.
-- The return type changes, so the function is dropped and recreated with explicit grants.

ALTER TABLE public.conversion_events DROP CONSTRAINT IF EXISTS conversion_events_upload_status_check;
ALTER TABLE public.conversion_events ADD CONSTRAINT conversion_events_upload_status_check CHECK (upload_status IN (
  'not_applicable','pending','uploading','uploaded','skipped_no_consent','skipped_no_gclid','skipped_jurisdiction',
  'skipped_gpc','skipped_click_expired','failed'));

DROP FUNCTION IF EXISTS public.get_lead_quality_pipeline(uuid, int);

CREATE FUNCTION public.get_lead_quality_pipeline(p_site_id uuid, p_days int DEFAULT 30)
RETURNS TABLE (
  total_classified      bigint,
  pending               bigint,
  uploaded              bigint,
  skipped_no_consent    bigint,
  skipped_no_gclid      bigint,
  failed                bigint,
  last_upload_at        timestamptz,
  priority_count        bigint,
  qualified_count       bigint,
  challenge_count       bigint,
  graded_in_period      bigint,
  median_hours_to_grade numeric,
  p90_hours_to_grade    numeric,
  skipped_click_expired bigint
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  WITH ce AS (
    SELECT *,
           created_at >= now() - make_interval(days => p_days) AS in_created,
           quality_classified_at >= now() - make_interval(days => p_days) AS in_graded,
           extract(epoch FROM (quality_classified_at - created_at)) / 3600.0 AS hours_to_grade
    FROM conversion_events
    WHERE site_id = p_site_id
      AND (created_at >= now() - make_interval(days => p_days)
           OR quality_classified_at >= now() - make_interval(days => p_days))
  )
  SELECT
    count(*) FILTER (WHERE in_created AND lead_quality IS NOT NULL),
    count(*) FILTER (WHERE in_created AND upload_status = 'pending'),
    count(*) FILTER (WHERE in_created AND upload_status = 'uploaded'),
    count(*) FILTER (WHERE in_created AND upload_status = 'skipped_no_consent'),
    count(*) FILTER (WHERE in_created AND upload_status = 'skipped_no_gclid'),
    count(*) FILTER (WHERE in_created AND upload_status = 'failed'),
    max(uploaded_to_ads_at) FILTER (WHERE in_created AND upload_status = 'uploaded'),
    count(*) FILTER (WHERE in_created AND lead_quality = 'Priority'),
    count(*) FILTER (WHERE in_created AND lead_quality = 'Qualified'),
    count(*) FILTER (WHERE in_created AND lead_quality = 'Challenge'),
    count(*) FILTER (WHERE in_graded),
    round((percentile_cont(0.5) WITHIN GROUP (ORDER BY hours_to_grade) FILTER (WHERE in_graded))::numeric, 1),
    round((percentile_cont(0.9) WITHIN GROUP (ORDER BY hours_to_grade) FILTER (WHERE in_graded))::numeric, 1),
    count(*) FILTER (WHERE in_graded AND upload_status = 'skipped_click_expired')
  FROM ce;
$$;

REVOKE ALL ON FUNCTION public.get_lead_quality_pipeline(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_lead_quality_pipeline(uuid, int) TO authenticated;
