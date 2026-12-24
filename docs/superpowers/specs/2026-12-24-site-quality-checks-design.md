# Site quality: accessibility and link checks for customer sites

Status: **phase 1 (links) built 2026-12-24** (`site-quality` function, `20261231200050_site_quality_links.sql`, Settings →
Site quality). Phase 2 (accessibility) waits for the browser decision below. Our own site is already checked in CI
(`scripts/a11y-check.mjs`, `scripts/link-check.mjs`, `.github/workflows/site-quality.yml`).

## Goal

A site owner sees which pages have accessibility problems and broken links, what to fix first, and whether a fix
worked. The value over a stand-alone checker: CortIQ knows which pages people visit, so problems are ranked by visits.

## What the check can and cannot say

- axe-core finds the part of WCAG 2.2 A/AA that a machine can decide. Keyboard flow, meaningful alt text and clear
  language need a person.
- Result words: "Problems found", "Needs a manual check", "No automatic problems found". Never "compliant", "passes
  WCAG", "accessible" or a legal verdict. No single score: it hides the difference between one serious fault on the
  checkout and forty small ones on an old page.
- Not tested is shown as "Not tested" with the reason (login, blocked, timeout), never as zero problems.

## Scope

| Phase | Content |
|---|---|
| 1 | Link check. Plain HTTP, no browser |
| 2 | axe on a chosen set of pages. Needs a browser |
| 3 | Schedule, comparison with the last run, line in the weekly report, alert for new serious problems |

Out of scope: automatic fixes, overlays, PDF checks, pages behind login.

## Phase 1: links

- Pages: `sitemap.xml` plus the most visited pages from `page_views`; at most 200 pages and 2,000 unique links per run.
- One request per second and host, own User-Agent, `robots.txt` honoured, SSRF guard and redirect handling reused from
  `_shared/uptime.ts` and the AI Visibility fetcher.
- States: `broken` (404, 410, DNS failure), `server_error` (5xx twice), `redirect_chain` (2 hops or more), `insecure`
  (http from https), `unclear` (401, 403, 429, bot challenge, timeout). `unclear` is never called broken.
- A link is broken only after two tries at least 10 minutes apart.
- Shown with: link text, pages it is on, visits to those pages in the last 28 days ("Not measured" when there are none).

## Phase 2: accessibility

- Runs axe-core in the Tracking Check browser worker, on up to 20 pages: the most visited, one per template where
  possible, plus pages the owner adds. Desktop and phone width.
- The consent banner is tested as its own state, then the page after a choice.
- Stored per finding: rule, impact, WCAG criterion, CSS selector and a masked HTML snippet (max 300 characters, text
  content and attribute values that look like personal data removed). No screenshots in phase 2.
- Blocked until the browser question is settled: today's hosted browser is not approved for customer sites
  (DPA 1.10 does not list it as a sub-processor).

## Data

- `site_quality_runs` (site, kind, started, finished, status, pages planned/tested, error).
- `site_quality_findings` (run, rule or link state, page path without query, detail, first seen, last seen, resolved).
- RLS: owner reads; only the service role writes. Retention follows the site, at most 400 days.
- A finding keeps its identity between runs (`rule + path + selector`, or `target + path`), so "new", "still there" and
  "fixed" are real comparisons. A finding on a page that was not tested this time keeps its last status.

## Interface

New view "Site quality" under Setup. First row: serious problems on visited pages, broken links, pages tested of pages
planned. Then a list ordered by impact × visits, each with what is wrong, where, and how to fix it. Export as CSV.

## Tests

- Link states from a local server (404, 410, 5xx, slow, redirect loop, 403, challenge page).
- SSRF: private addresses and redirects to them are refused.
- A failed or partial run never closes findings.
- Copy test: the words listed under "never" do not occur.

## Decisions needed

1. Browser for phase 2: the planned EU browser, or the hosted one with a new sub-processor entry and 30 days' notice.
2. Limits per plan (pages, frequency).
3. Whether the public site gets a free one-page check, as Tracking Check does.
4. Relation to the separate Web Quality tender spec, which has a larger crawler; phase 1 should reuse its data model if
   that work goes ahead.
