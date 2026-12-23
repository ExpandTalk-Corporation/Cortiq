# AI Visibility: schema depth, crawl signals and run comparison

Date: 2026-12-23. Status: approved by the owner (2026-12-23), built in one PR.
Scope: `geo-analyze`, `_shared/geo/*`, the AI Visibility tab. Source: gap review against the local
`geo-seo-claude` skill and `geo-audits` workspace (only ideas taken, no code, data or customer names).

Not in scope (decided): brand-mention and per-platform scores (SentriSK scope, 2026-11-21; heuristic weights),
E-E-A-T scoring, proposals/CRM, PDF, IndexNow (a key file lives at `/{key}.txt` and cannot be found without the key),
llms.txt link checks.

## Principles

- Every new check reads only what the audit fetched (HTML, response headers, robots.txt, sitemaps). No guessed values.
- New checks are **recommendations without score weight**. `SCORE_VERSION` stays 8; stored scores are unchanged, so
  run comparison stays valid across this release.
- Each recommendation has a stable `key` and a `VERIFY` line in `fix-brief.ts`.
- One code path for both modes: the page checks return keys per page; `pageSignalRecommendations()` turns them into
  recommendations. Page mode passes one page; site mode passes every sampled page (home included) and lists `urls`.

## Point 2 — schema depth (`_shared/geo/page-signals.ts`)

JSON-LD nodes from `jsonLdNodes()`; `{"@id"}` references are resolved against the page's own nodes.

| Key | When | Priority |
|---|---|---|
| `schema_same_as` | An organisation node (Organization and its subtypes, LocalBusiness types) has a `name`, and no organisation node on the page has a non-empty `sameAs` | low |
| `schema_author_missing` | An article node (Article, NewsArticle, BlogPosting, TechArticle, ScholarlyArticle, Report) has no `author` | medium |
| `schema_author_org` | Every resolvable author of an article node is an organisation (no Person) | low |
| `schema_rich_result_limited` | FAQPage or HowTo type present | low |
| `schema_offer_missing` | The page text has ≥ 2 price mentions (currency symbol or code next to a number) and no Product, Offer, AggregateOffer, SoftwareApplication or Service type | low |

Copy facts:
- Google shows FAQ rich results only for well-known, authoritative government and health sites (since August 2023)
  and no longer shows HowTo rich results (since September 2023). The markup is still valid schema.org; the advice is
  "no change needed if the page really is a FAQ or guide; do not add it for the rich result".
- Author: Person for a person, Organization for an organisation (Google's Article guidance). Only flagged when no
  Person is named; "leave it if the organisation really is the author".
- sameAs: profiles the organisation controls or that are about it (company registry, LinkedIn, Wikidata). Never a
  claim that it raises citations.
- An unresolvable author reference is skipped (cannot determine), never reported as missing.

## Point 3 — crawl signals

Robots directives (`page-signals.ts`), from `<meta name="robots">`, `<meta name="googlebot">` and the
`X-Robots-Tag` response header (`googlebot: noindex, nofollow` scopes until the next prefix; `max-snippet:0` is a
value, not a scope):

| Key | When | Priority |
|---|---|---|
| `robots_noindex` | `noindex` or `none` for all crawlers or Googlebot | high |
| `robots_nosnippet` | `nosnippet` or `max-snippet:0` for all crawlers or Googlebot | medium |
| `robots_noai` | `noai` or `noimageai` for any scope | low |

Copy facts: Google's AI features (AI Overviews, AI Mode) follow the same controls as Search, so `noindex` keeps the page
out and `nosnippet` keeps its text out of them. `noai`/`noimageai` are not part of the robots standard and the large
AI crawlers do not document support; to stop training crawlers use robots.txt groups. Each says "if intended, leave it".

Sitemap (site mode only; page mode does not read sitemaps), from `discoverSiteUrls()`:

| Key | When | Priority |
|---|---|---|
| `sitemap_not_in_robots` | A sitemap was found on a usual path and robots.txt has no same-site `Sitemap:` line | low |
| `sitemap_lastmod_identical` | ≥ 10 URLs in the sitemap files read carry `lastmod` and all share one date | low |

Copy facts: Google uses `lastmod` only when it is consistently accurate; Bing uses it for crawl scheduling. One date
on every URL usually means the sitemap is stamped when generated. The figures cover the sitemap files read (at most
5 child sitemaps).

## Point 1 — comparison between runs (`_shared/geo/audit-delta.ts`, AI Visibility tab)

- `previousAudit(history, current)`: the latest earlier audit of the same URL, same `score_version` and same mode
  (site vs page). Another score version → "Previous audit used score model vN: not compared" — never a mixed delta.
- `compareAudits(prev, curr)`: score differences (overall + categories; citability only when both are reliable) and
  recommendations fixed / new / still open, matched on `key` + `section` (issue text for keyless legacy rows), so
  count changes inside an issue text are not a "new" issue.
- Tab: a "Since the previous audit" card under the score cards (date, deltas, fixed and new lists). "Audited pages"
  gets a "Change" column (overall vs the previous same-version audit of that URL; "—" when none).
- Copy: "changed since", never "improved visibility" — a score change is a change in what this audit measures.
- History = the 50 latest rows the tab already loads; a fresh run is prepended client-side.

## Tests

`tests/foundation/geo-page-signals.test.mjs` (schema, robots, sitemap, grouping, VERIFY lines) and
`tests/foundation/geo-audit-delta.test.mjs` (matching, version guard, citability rule). Synthetic sites only.
