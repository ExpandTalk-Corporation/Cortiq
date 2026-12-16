# Adaptive Traffic Baseline (P1) — design

Date: 2026-12-07 · Status: implemented in shadow mode (atb-1), pilot sites only; see "Implementation notes" at the end · Branch: `fix/measurement-gaps`
Builds on: measurement health (`2026-11-19-measurement-health-design.md`), aggregate measurement
(`2026-10-29-aggregate-measurement-and-pixel-readiness-design.md`), the agent ontology and the AI bot registry.

## Goal

For each site and day, estimate how much traffic was **normal** for that site and how much was **excess**, with an
uncertainty range. Say what the excess most likely is (verified bot, suspected automated, unexplained anomaly)
without ever calling anything a verified human or a verified bot unless a registry match proves it.

The first version runs in **shadow mode** on six pilot sites and changes no customer number. Customer-facing
use is decided after the pilot, against acceptance criteria fixed in this document before the pilot data is analysed.

**Not in this phase:** machine learning, new collectors, fingerprinting or any extended identification, changes to
consent handling, a new pipeline beside measurement health, deleting or rewriting raw data.

## Why (facts, production 2026-12-07)

- On the aggregate-only pilot site, a normal day is 30–80 visits. Two crawler waves (3 days in mid-November and 7 days
  from late November into December) added roughly 9 100 of 10 400 visits in the period. The burst filter (more than 3
  new direct visitors per page per 10 s) caught a small part: the waves were spread out in time and across IPs.
- Both waves were direct, single page, one page view per visit, one device class. Engagement time could not help:
  the site ran a beacon older than 5.5.9, so engagement time was **missing**, not zero (fixed in P0).
- The browser AI layer is consent-gated, so an aggregate-only site has no AI rows. "0 AI visits" there meant
  "not measured" (fixed in P0).
- Skip reasons in `aggregate-hit`: `bot`, `disabled`, `gpc`, `unavailable`, `rate_limited`, `jurisdiction`, `burst`,
  `tracking_check` (P0). Only `burst` is counted (`aggregate_filtered_daily`). `gpc` is already counted in
  `jurisdiction_decisions_daily` (reason `gpc`). Registry-matched `bot` skips are not counted anywhere.
- `aggregate_visitors` (per-visit rows with entry path, page views, engagement, start/last-seen time) is deleted
  when the UTC day ends. Any shape signal must be rolled up before that, as daily aggregates.
- Independent sources are thin: Search Console data (`gsc_data`) has no daily date dimension, only periods;
  `server-hit` stores bots only (no human requests), and only one pilot site sends server logs.

## Pilot sites

Names stay out of the repository (public repo). The pilot list lives in an admin table, by site id.

| Pilot | Streams | History at start | Independent support |
|---|---|---|---|
| A | aggregate only | ~1 month, two known crawler waves | GSC (periods) |
| B | consented sessions + aggregate (aggregate from 2026-12-06) | sessions ~months, aggregate 1 day | GSC (small) |
| C | consented sessions | months | GSC |
| D | consented sessions | months | GSC (small) |
| E | consented sessions | months | GSC |
| F | consented sessions | months | GSC, server logs (bots) |

Pilot A has known waves and is the main validation set. Pilot B tests a cold start on the aggregate stream next to a
long consented-session history on the same site.

## Gap analysis

| Need | Today | Gap |
|---|---|---|
| Expected volume per site/day | none | baseline model (§3) |
| Protection against crawlers spread over time/IPs | burst filter (per page, 10 s) | day-level excess + shape signals (§3.3) |
| Verified bots counted | dropped silently in `aggregate-hit` | count `bot` skips per ontology class (§2.2) |
| GPC kept apart from bots | in `jurisdiction_decisions_daily` | read from there only; never mixed in (§2.2) |
| Shape of a day's traffic | lost at UTC day end | daily shape rollup before deletion (§2.1) |
| Missing vs zero | P0 for engagement time and AI | carried into the shape rollup and the model (§2.3) |
| Uncertainty in reported numbers | none | ranges on normal/excess (§3.5) |
| Versioned calculation | none | `method_version` on every output row (§4) |
| Test traffic | Tracking Check now skipped everywhere (P0) | uptime fetches HTML only and never runs the beacon; no gap |
| Data-quality status shared across reports | measurement health checks per area | quality status per metric (§6, long term) |

## 1. Classes

Three labels for **excess traffic**, plus "normal". They are labels on estimated traffic volumes per day, not visitor
types: they are never written to `unified_visitors`, `VISITOR_TYPES` or `bot_catalog`, and never to a single visit.

| Label | Meaning | Evidence required |
|---|---|---|
| `verified_bot` | Traffic whose User-Agent matched the AI bot registry or `OTHER_BOTS` (ontology class under `automated_agent`) | Registry/ontology match. Counted, never part of normal or excess visits (it was never stored as a visit) |
| `suspected_automated` | Excess whose shape matches automation | Excess above the band **and** ≥2 shape rules (§3.3) |
| `unexplained_anomaly` | Excess without an automation shape and without an explanation | Excess above the band, <2 shape rules, no explanation (§3.4) |
| `explained_peak` | Excess with a plausible human explanation (campaign, referral, search growth) | Excess above the band and an explanation rule (§3.4) |
| normal | Within the band | — |

`verified_bot` reuses the ontology: the class comes from `classifyAgent()` (registry first, then `OTHER_BOTS`). Headless
and audit-tool UAs (`AUTOMATION_PATTERN` in `aggregate-hit`) count as `generic_bot`. No new class tree is introduced.

Wording rule: excess is "estimated", never "bots" or "fake". Normal is "estimated normal traffic", never "humans".

## 2. Data

### 2.1 Daily shape rollup (aggregate stream)

A new table `aggregate_shape_daily`, written by the hourly `aggregate_retention` job **before** it deletes
`aggregate_visitors` for the ended day. Only counts per site, day and segment; no hashes, no paths beyond what
`aggregate_pages_daily` already stores.

Segment = `direct` | `referral` | `search` | `campaign` (any `utm_source`) | `email` (`utm_medium` in email/newsletter)
Device is not part of the key: `device_counts jsonb` holds visits per stored device class. Columns per segment:

- `visits`, `single_pageview_visits`, `pv2plus_visits`
- `top_entry_share` (share of visits whose entry path is the day's most common entry path in the segment)
- `entry_paths` (distinct entry paths)
- `hour_counts integer[24]` (visit starts per UTC hour)
- `engaged_visits`, `engagement_measured_visits` (visits with at least one engagement ping), `engagement_ms`
- `zero_duration_visits` (last seen = start and no engagement ping) — only meaningful when engagement is measured
- `device_counts jsonb`

Rollups run for pilot sites only (`traffic_baseline_pilot_sites`) while the model is in shadow mode, and shape rows
are deleted after 400 days. `aggregate_visitors` keeps one row per visitor hash and day (the latest visit), so the
aggregate shape is a sample of the day's visits, not every visit; visit totals for the model come from
`aggregate_sources_daily`. A failing rollup raises a warning and the hashes are deleted anyway.

The consented-session stream (`tracking_sessions`) is kept by retention anyway, so its rollup can be computed nightly by
the same SQL function (`rollup_shape`, `rollup_sessions_shape_range`, called by the nightly function); it lands in the
same table with `stream = 'sessions'`. Sessions store no entry path, so `top_entry_share` is null there (missing, the
rule does not fire); an own-host referrer counts as direct.

### 2.2 Exclusion counts

`aggregate_filtered_daily` keeps its key and accepts reason `bot:<class>` (CHECK `^bot:[a-z_]{1,40}$`) next to
`burst`. `aggregate-hit` counts a bot **pageview** on an enabled site whose host matches through
`count_aggregate_bot(site, class)` (class from `classifyAgent()`; headless tools, empty and browser-looking UAs =
`generic_bot`), rate-limited per site (`aggbot:<site>`), and answers `{ skipped: 'bot' }` as before, also for an
unknown key. `get_aggregate_summary.filtered_hits` counts `burst` only, so the dashboard number is unchanged. `tracking_check`, `disabled`, `rate_limited`, `unavailable`
and `jurisdiction` stay uncounted (operational, not traffic).

GPC is **not** added here. Where a report needs it, it reads `jurisdiction_decisions_daily` (reason `gpc`). The
baseline model never reads GPC counts: an objection is not a traffic signal.

### 2.3 Missing vs observed zero

Every shape signal that depends on engagement is computed only when `engagement_measured_visits / visits ≥ 0.5`
for that segment and day; otherwise it is `null` (missing) and the rule that uses it does not fire. A `0` is stored
only when it was observed. The same applies to the AI column: `null` when the site has no consented visits and no
server hits (P0 `aiVisitsStatus`).

### 2.4 Raw data

Raw daily tables (`aggregate_sources_daily`, `aggregate_pages_daily`, `tracking_sessions`, …) are never changed by
the model. Model output goes to its own table (§4). Removing the model leaves every existing number as it was.

## 3. Calculation method (version `atb-1`)

Plain robust statistics. Every constant below is part of the method version; changing one bumps the version.

### 3.1 Series

Per site, stream (`aggregate`, `sessions`) and segment: daily visits `y_d`. The total series is the sum of segments.
Excess is computed per segment and summed; that keeps a crawler wave in `direct` from hiding behind normal search traffic.

### 3.2 Protected baseline

For day `d`, the training window is the 28 days before `d` with three protections:

1. **Flagged days out.** A day already labelled `suspected_automated` or `unexplained_anomaly` in that segment is not
   used. Days stay flagged, so a long wave cannot enter its own baseline after a week.
2. **Level** `m` = median of the remaining days; **spread** `s = max(1.4826 · MAD, sqrt(m), 2)` (the `sqrt(m)` term is
   the Poisson floor for small counts; 2 visits is the absolute floor).
3. **Weekday factor** `w(dow)` = median of `y / m` on unflagged days of that weekday, clamped to `[0.7, 1.3]`, and only
   used with ≥3 unflagged days of that weekday; else 1. The clamp keeps a weekly crawler (every Monday) from becoming
   a weekday pattern.
4. **Growth gate.** The level may rise at most 25 % per 7 days. Faster rises are accepted only when at least one
   independent signal moves the same way in the same period (§3.6). Without corroboration the excess stays excess and
   is labelled; a real step change then shows as `explained_peak` or `unexplained_anomaly` until the gate lets the level
   catch up, which is the conservative direction.
5. **Level shift.** A run of `unexplained_anomaly` days that has lasted 14 days is re-admitted as the new level (only
   `unexplained`, never `suspected_automated`: a crawler stays out however long it runs).

Expected `e_d = m · w(dow)`, band `[e_d − 2.5 s, e_d + 2.5 s]` (lower bound ≥ 0).

### 3.3 Shape rules (suspected automated)

Evaluated on the **excess part** of a segment-day: the day's shape is compared with the median shape of the training
days. Each rule fires on its own; `suspected_automated` needs excess above the band and ≥2 rules.

| Rule | Fires when |
|---|---|
| `single_page_flood` | single-page-view share ≥ baseline share + 0.25 and ≥ 0.85 |
| `entry_concentration` | top entry share ≥ baseline + 0.30 |
| `hour_concentration` | ≥ 50 % of the day's visits in ≤ 3 hours while the baseline spreads over ≥ 10 hours |
| `zero_duration` | engagement measured (§2.3) and zero-duration share ≥ baseline + 0.30 |
| `device_skew` | one device class ≥ baseline share + 0.30 |
| `no_explanation_segment` | excess sits ≥ 80 % in `direct` |

Rules that need engagement are skipped when it is missing. With all engagement rules skipped, `suspected_automated`
still needs 2 of the remaining 4.

### 3.4 Explanation rules (explained peak)

| Rule | Fires when |
|---|---|
| `campaign` | ≥ 50 % of the excess sits in `campaign` or `email` segments |
| `referral_spread` | ≥ 50 % of the excess comes from referrals and ≥ 3 distinct referrer domains carry it |
| `search_growth` | ≥ 50 % of the excess sits in `search` and GSC clicks for the covering period rose ≥ 25 % (§3.6) |
| `engagement_like_normal` | engagement measured and engaged share of the excess within ±0.15 of the baseline share |

An explanation rule wins over shape rules only when no shape rule fires on the same segment. If both fire, the
label is `unexplained_anomaly` (conflicting evidence is reported as such, not resolved by guessing).

### 3.5 Output and uncertainty

Per segment-day: `observed`, `expected`, `band_low`, `band_high`,
`excess_low = max(0, observed − band_high)`, `excess_high = max(0, observed − band_low)` when labelled, else 0;
`normal_low = observed − excess_high`, `normal_high = observed − excess_low`.

Period totals add the per-day values; the range is the sum of the per-day ranges (conservative, no independence
assumption). The UI, when it exists, shows "estimated normal traffic 1 100–1 300 (estimated excess 9 000–9 200)",
never a single number for either.

### 3.6 Independent support

- **GSC**: periods only. Search clicks for the GSC period covering the days are compared with the same-length period
  before. Used only by `search_growth` and the growth gate. GSC is support, not truth: it does not see
  non-Google traffic, and its periods are coarser than days.
- **Server logs** (sites that send them): bot volume only. A same-day rise in server-log bot hits next to a
  `suspected_automated` day is stored as `support: server_log_bot_rise`, never as proof. Server logs carry no human
  requests, so they never confirm normal traffic.
- **Consented sessions vs aggregate** (sites with both, pilot B): if aggregate excess has no matching rise in consented
  sessions, that supports `suspected_automated` (`support: stream_divergence`). atb-1 reads it as "every sessions
  segment that day is `ok` and `normal`"; it does **not** check that the consent rate was stable (a later version).
- GSC: `gsc_data` (dimension `page`) per period vs the same-length period before, rise = ≥ 1.25×. Server logs: a day
  is a rise when its bot hits are ≥ max(20, 2 × median of the previous 28 days), with ≥ 7 days of history.

Support is recorded with the label. It never changes a label by itself.

### 3.7 New sites (cold start)

| History (unflagged days in segment) | Behaviour |
|---|---|
| < 7 | status `learning`. No band. Shape rules run against fixed thresholds (single-page ≥ 0.9, top entry ≥ 0.8, hour concentration as above) and can only label `suspected_automated` with excess "not measurable" |
| 7–13 | band with `s` × 1.5; growth gate off; labels allowed, ranges wide |
| ≥ 14 | full method |

A new site never gets a baseline learned from its first wave: days flagged in `learning` are excluded once the
baseline starts.

## 4. Storage and versioning

`traffic_baseline_daily` (service role writes; owner read through a SECURITY INVOKER RPC later; RLS on):

`site_id, day, stream, segment, method_version, observed, expected, band_low, band_high, excess_low, excess_high,
label, rules text[], support text[], missing text[], status ('ok'|'learning'), computed_at`. `missing` lists the
rules that could not run for lack of data (e.g. engagement not measured), so a missing signal is never read as calm.
`label` is null on a learning day that nothing flagged. Primary key
`(site_id, day, stream, segment, method_version)`.

- Rules and constants live in `supabase/functions/_shared/traffic-baseline/` (pure TypeScript, `METHOD_VERSION`
  constant), with a SQL twin only where needed. A test keeps the constants equal in both, like `conversion-alerts`.
- A new version is computed beside the old one; old rows stay. Reports name the version they read.
- Runs nightly (pg_cron) for sites in `traffic_baseline_pilot_sites` (admin table, site ids). A backfill over the
  existing aggregate days runs once per version; shape signals exist only from the day the rollup ships, so backfilled
  days carry `rules` without shape rules and their labels can only be `unexplained_anomaly` or `explained_peak`.

## 5. Test cases (synthetic series in foundation tests, PGlite fixture)

| # | Case | Series | Expected |
|---|---|---|---|
| T1 | Viral spike | 50/day, then one day 600, mostly referral from 5 domains, engagement like normal | `explained_peak`; baseline unchanged next day |
| T2 | Newsletter send | 50/day, Tuesday 250 with `utm_medium=email` | `explained_peak` (`campaign`) |
| T3 | Organic growth | 50 → 100 over 8 weeks, search-led, GSC clicks rise | baseline follows within the growth gate; no day labelled |
| T4 | Uncorroborated step | 50 → 150 overnight, direct, no GSC change, shape normal | `unexplained_anomaly` until gate catches up; never `suspected_automated` |
| T5 | Distributed crawler, short | 50/day, 3 days of +1 500 direct single-page, one entry path, one device | `suspected_automated` on all 3; excess range contains 1 500 |
| T6 | Distributed crawler, long | as T5 for 10 days | all 10 days labelled; baseline after the wave equals before ±10 % |
| T7 | Weekly crawler | +300 every Monday for 8 weeks, direct single-page | every Monday labelled; weekday factor stays ≤ 1.3 |
| T8 | Missing engagement | T5 with engagement missing | still `suspected_automated` from non-engagement rules; engagement rules reported as skipped |
| T9 | Observed zero engagement | T5 with engagement measured and zero | `zero_duration` fires |
| T10 | Cold start + wave | new site, wave on day 3 | `learning`, labelled from fixed thresholds; wave days never in later baseline |
| T11 | Small site | 3/day with noise 0–8 | no labels (Poisson floor) |
| T12 | Conflicting evidence | campaign excess that is also single-page flood | `unexplained_anomaly` |
| T13 | GPC | GPC skip counts rise | no change to any label or baseline |
| T14 | Version bump | change one constant | new rows under new version; old rows untouched |

## 6. Measurement health integration

- New check `traffic_baseline` (shadow: admin only until approved). Status `unknown` while `learning` or under the
  P0 volume floor (50 visits in 7 days); `warning` when ≥ 1 of the last 7 days is `suspected_automated` or
  `unexplained_anomaly` with `excess_low > 0`. Sentences say "suspected" or "unexplained", never "bots".
- Long term (not in P1): measurement health exposes a quality status per metric and period — `reliable`,
  `estimated` (model applied, ranges shown), `not_measurable` (missing data, P0 semantics) — that the Overview,
  Analytics and AI insights read instead of each deciding for themselves.

## 7. Shadow mode

- Computed for the six pilots only. Nothing in customer dashboards, exports, the public API, MCP or AI insights reads
  `traffic_baseline_daily` during the pilot.
- An admin view lists per pilot and day: observed, expected band, label, rules, support.
- Pilot length: 28 days of new data after the shape rollup ships, plus the backfill.

## 8. Acceptance criteria (fixed before pilot data is analysed)

The pilot passes when **all** hold. They are written now, before any pilot output exists; changing them after the
pilot starts needs a written reason in this spec.

1. **Known waves (pilot A).** Every day of both known waves is labelled `suspected_automated` or
   `unexplained_anomaly` (via backfill and live), and the summed `excess_low..excess_high` range of each wave contains
   the hand-estimated excess (observed minus the 30–80 normal range).
2. **No learning of waves.** On pilot A, the expected level on the 7 days after each wave is within ±20 % of the
   7 days before it.
3. **Synthetic tests.** T1–T14 pass.
4. **False alarms.** Across pilots C–F (no known waves), at most 2 labelled days per site per 28 days, and every
   labelled day is reviewed by hand: a label counts as false only when the reviewer finds a normal explanation in the
   data the model had (campaign, referral, known send).
5. **Calm sites stay calm.** On days without labels, `normal_low ≤ observed ≤ normal_high` and `excess = 0` on ≥ 95 %
   of days per site.
6. **Ranges are honest.** On labelled days the range `excess_high − excess_low` is reported; no labelled day reports
   a range of 0 unless observed is far outside the band (`observed − band_high > 5 s`).
7. **Missing stays missing.** No rule that needs engagement fires on a day with engagement missing (§2.3), verified in
   the output rows.
8. **GPC separate.** No baseline output changes when GPC counts change (T13 on real data: re-run with GPC counts
   removed gives identical rows).
9. **Privacy.** Code review confirms: no new identifiers, no per-visit storage beyond the existing UTC-day retention, no
   new fingerprint signals, no change to consent gates; DPA text unchanged or an updated draft attached.

Failing a criterion means a new method version and a new pilot round, not a threshold tweak on the same data.

## 9. Rollout after the pilot (decided later)

Only after review of the pilot result: the Overview shows estimated normal traffic with ranges next to observed traffic
on sites where the model is `ok`, labelled as an estimate with the method version. Observed numbers stay available;
the model never silently replaces them.

## Open questions

1. Is the daily shape rollup (hour histogram, entry-path concentration per segment) covered by the current DPA text for
   aggregate measurement, or does it need a line? Jurist-agent check before it ships.
2. Should `explained_peak` excess count as normal in a future customer view? (Proposal: yes, shown as "peak, explained
   by campaign".)
3. Pilot B's aggregate stream starts in the cold-start phase during the pilot; is that enough, or should its
   acceptance read only the sessions stream?

## Implementation notes (atb-1, 2026-12-07)

- Migration `20261231200024_traffic_baseline.sql`: `traffic_segment()` (SQL twin, test keeps the lists equal),
  `aggregate_shape_daily`, `rollup_shape`, `rollup_sessions_shape_range`, `aggregate_retention` (rollup before delete),
  `count_aggregate_bot`, `traffic_baseline_daily`, `traffic_baseline_inputs(site, stream, from, to)` (visits per day and
  segment, top-20 referrers for referral, shape beside them) and `traffic_baseline_support(site, from, to)` (GSC rise and
  server-log hits per day). All tables RLS on, service role only; no owner read path yet.
- `traffic-baseline` Edge Function, pg_cron 02:30 UTC, `x-cron-secret` as site-uptime: per pilot site, last 180 days,
  sessions stream first, upsert on the versioned key. Pure parts in `_shared/traffic-baseline/model.ts` and `inputs.ts`.
- Pilot site ids are inserted by hand into `traffic_baseline_pilot_sites` after deploy and never committed.
- Backfill: the 180-day window recomputes every run, so the first run is the backfill; shape exists only from deploy.
