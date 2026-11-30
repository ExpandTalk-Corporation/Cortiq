-- One row per target. Paste the output into docs/runbooks/funnel-engine.md.
-- Every expected metric gets a row: a measurement that is missing shows as MISSING and counts as a failure.
-- failed: calls that raised, timed out or (ingest) returned NULL, i.e. inserted nothing; null_returns is that last
-- part on its own. Any failed call fails its metric. The nightly backfill runs over the site retention (365 days by
-- default; the seeded data covers the last 90), so the nightly numbers are not a 90-day backfill.
-- After the table, the script RAISEs when any row is not PASS, so run.mjs exits non-zero (release gate, spec 6F).
CREATE TEMP TABLE loadtest_summary AS
WITH p AS (
  SELECT label, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95, count(*) FILTER (WHERE failed) AS failed,
         count(*) FILTER (WHERE null_return) AS null_returns
    FROM loadtest.timings GROUP BY label
), r AS (SELECT DISTINCT ON (label, metric) * FROM loadtest.results ORDER BY label, metric, ended_at DESC),
overlap AS (
  SELECT i.started_at < n.ended_at AND n.started_at < i.ended_at AS ok
    FROM r i, r n WHERE i.label = 'during_backfill' AND i.metric = 'ingest_window'
     AND n.label = 'nightly_concurrent' AND n.metric = 'nightly_job'
), measured AS (
  SELECT 'ingest_p95' AS metric, p95 AS value, failed, null_returns,
         p95 <= :ingest_p95_ms AND failed = 0 AND null_returns = 0 AS pass FROM p WHERE label = 'baseline'
  UNION ALL
  SELECT 'ingest_p95_during_backfill', p95, failed, null_returns,
         p95 <= :ingest_p95_ms AND failed = 0 AND null_returns = 0 AND coalesce((SELECT ok FROM overlap), false)
    FROM p WHERE label = 'during_backfill'
  UNION ALL
  SELECT 'hourly_job', ms, 0, 0, ms < :hourly_job_ms FROM r WHERE label = 'reads' AND metric = 'hourly_job'
  UNION ALL
  SELECT 'nightly_job', ms, 0, 0, ms < :nightly_job_ms FROM r WHERE label = 'nightly_job' AND metric = 'nightly_job'
  UNION ALL
  SELECT 'nightly_procedure', ms, 0, 0, ms < :nightly_job_ms FROM r WHERE label = 'nightly_job' AND metric = 'nightly_procedure'
  UNION ALL
  SELECT 'report_p95', p95, failed, 0, p95 < :report_ms AND failed = 0 FROM p WHERE label = 'report'
  UNION ALL
  SELECT 'explore', p95, failed, 0, p95 < least(:explore_ms, 8000) AND failed = 0 FROM p WHERE label = 'explore'
)
SELECT e.metric, round(m.value::numeric, 1) AS ms, m.failed, m.null_returns, e.target,
       CASE WHEN m.metric IS NULL THEN 'MISSING' WHEN m.pass THEN 'PASS' ELSE 'FAIL' END AS result
  FROM (VALUES
    ('ingest_p95', '<= ' || :ingest_p95_ms || ' ms, 0 failed, 0 NULL returns'),
    ('ingest_p95_during_backfill', '<= ' || :ingest_p95_ms || ' ms, 0 failed, 0 NULL returns, overlapping'),
    ('hourly_job', '< ' || :hourly_job_ms || ' ms, no funnel failed'),
    ('nightly_job', '< ' || :nightly_job_ms || ' ms, backfill over site retention (365 days by default)'),
    ('nightly_procedure', '< ' || :nightly_job_ms || ' ms, backfill over site retention (365 days by default)'),
    ('report_p95', '< ' || :report_ms || ' ms'),
    ('explore', '< ' || :explore_ms || ' ms and < 8000 ms (authenticated timeout), 0 timed out')
  ) AS e(metric, target)
  LEFT JOIN measured m ON m.metric = e.metric;

SELECT * FROM loadtest_summary ORDER BY metric;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(metric || ' ' || result, ', ' ORDER BY metric) INTO v FROM loadtest_summary WHERE result <> 'PASS';
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'load test FAIL: %', v;
  END IF;
END $$;
