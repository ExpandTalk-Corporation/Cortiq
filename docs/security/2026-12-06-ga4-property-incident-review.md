# GA4 property and Google functions: incident review (2026-12-06)

## What was open

| Gap | Fixed in | Deployed |
|---|---|---|
| `ga4-ai-traffic` and `ga4-import` ran with the service role and took `site_id` from the body with no owner check. | #232 (`requireSiteAccess`, `verify_jwt = true`) | 2026-12-06 |
| Site owners could set `sites.ga_property_id` to any value. All GA4 functions read it with one shared service account, so a site could point at another customer's property shared with that account. | #232 (`20261221000001_ga_property_guard.sql`: admin/server only, every change logged to `ga_property_changes`) | 2026-12-06 |
| `ga4-conversion-sync` and `sitekit-sync`: service role, no auth, `siteId` from the body. The first could insert `conversion_events` for any site and forward them to GA4. | #233 (functions removed from repo and prod) | 2026-12-06 |
| `run_canary_retention()` (SECURITY DEFINER) executable by PUBLIC/anon. | #233 (`20261222000001`) | 2026-12-06 |

## Verification after deploy

- `ga4-ai-traffic` and `ga4-import`: 401 without auth and with the anon key only.
- Guard triggers enabled; guard and log functions have no PUBLIC execute.
- A non-admin `UPDATE` of `ga_property_id` raised `ga_property_id_locked` (tested in a rolled-back transaction).
- `ga4-conversion-sync`, `sitekit-sync`, `google-sitekit-data`: 404.
- `run_canary_retention()`: anon and authenticated cannot execute; service_role and postgres can.
- Legitimate access: owner checks only reject callers who do not own the site. The dashboard path for an owner's
  own site still needs a manual check in the browser.

## Log review

Source: Supabase edge logs (`function-edge`), searched per day for `ga4-` and `sitekit-sync`, plus function
console logs. Exported 14 days; data exists only for the last ~7 days (2026-11-29 → 2026-12-06).
Raw exports contain IP addresses and are kept outside the repo.

- 35 requests to GA4 functions in the window:
  - `ga4-ai-traffic`: 10 OPTIONS, 11 POST (all 500).
  - `ga4-kpi-dashboard`: 5 OPTIONS, 5 POST (all 500).
  - `ga4-ai-traffic` and `ga4-import`: 4 POST with 401, which were the verification calls after deploy.
- All 35 came from one client IP, the same one the verification calls were made from (the operator's own machine).
- The site IDs in the console logs belong to two sites with the same owner.
- `ga4-import`, `ga4-conversion-sync`, `sitekit-sync`: no calls before the verification.
- Database state: two sites have a GA4 property, both with the same owner; no property ID is used by more than one
  site; `ga_property_changes` is empty (no change since the guard was deployed).

**Finding:** no sign of unauthorised use in the period the logs cover.

## What cannot be verified

- Anything before ~2026-11-29: edge logs are not retained longer.
- Past changes to `ga_property_id`: there was no change log before 2026-12-06. Only the current values can be
  checked (see above).
- Who wrote each `conversion_events` row: rows carry no marker of the writing function. The table holds only 2 rows
  (both 2026-11-23, both with a session, none with `form_data`, all on sites of one owner), so no foreign-site rows exist
  today; rows deleted earlier cannot be checked.
- Whether data in a 500 response reached the caller: response bodies are not logged.
