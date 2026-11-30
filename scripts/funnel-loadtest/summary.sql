-- One row per target. Paste the output into docs/runbooks/funnel-engine.md.
-- Every expected metric gets a row: a measurement that is missing shows as MISSING and counts as a failure.
WITH p AS (
  SELECT label, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95, count(*) FILTER (WHERE failed) AS failed
    FROM loadtest.timings GROUP BY label
), r AS (SELECT DISTINCT ON (label, metric) * FROM loadtest.results ORDER BY label, metric, ended_at DESC),
overlap AS (
  SELECT i.started_at < n.ended_at AND n.started_at < i.ended_at AS ok
    FROM r i, r n WHERE i.label = 'during_backfill' AND i.metric = 'ingest_window'
     AND n.label = 'nightly_concurrent' AND n.metric = 'nightly_job'
), measured AS (
  SELECT 'ingest_p95' AS metric, p95 AS value, p95 <= :ingest_p95_ms AND failed = 0 AS pass FROM p WHERE label = 'baseline'
  UNION ALL
  SELECT 'ingest_p95_during_backfill', p95,
         p95 <= :ingest_p95_ms AND failed = 0 AND coalesce((SELECT ok FROM overlap), false) FROM p WHERE label = 'during_backfill'
  UNION ALL
  SELECT 'hourly_job', ms, ms < :hourly_job_ms FROM r WHERE label = 'reads' AND metric = 'hourly_job'
  UNION ALL
  SELECT 'nightly_job', ms, ms < :nightly_job_ms FROM r WHERE label = 'nightly_job' AND metric = 'nightly_job'
  UNION ALL
  SELECT 'nightly_procedure', ms, ms < :nightly_job_ms FROM r WHERE label = 'nightly_job' AND metric = 'nightly_procedure'
  UNION ALL
  SELECT 'report_p95', p95, p95 < :report_ms FROM p WHERE label = 'report'
  UNION ALL
  SELECT 'explore', p95, p95 < least(:explore_ms, 8000) AND failed = 0 FROM p WHERE label = 'explore'
)
SELECT e.metric, round(m.value::numeric, 1) AS ms, e.target,
       CASE WHEN m.metric IS NULL THEN 'MISSING' WHEN m.pass THEN 'PASS' ELSE 'FAIL' END AS result
  FROM (VALUES
    ('ingest_p95', '<= ' || :ingest_p95_ms || ' ms, 0 failed'),
    ('ingest_p95_during_backfill', '<= ' || :ingest_p95_ms || ' ms, 0 failed, overlapping'),
    ('hourly_job', '< ' || :hourly_job_ms || ' ms'),
    ('nightly_job', '< ' || :nightly_job_ms || ' ms'),
    ('nightly_procedure', '< ' || :nightly_job_ms || ' ms'),
    ('report_p95', '< ' || :report_ms || ' ms'),
    ('explore', '< ' || :explore_ms || ' ms and < 8000 ms (authenticated timeout), 0 timed out')
  ) AS e(metric, target)
  LEFT JOIN measured m ON m.metric = e.metric
 ORDER BY e.metric;
