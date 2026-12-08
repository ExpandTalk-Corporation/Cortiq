# Product heatmap — logged-in usage as its own purpose

Date: 2026-12-02 · Status: draft for review · Priority P2, after Jurisdiction Engine v2
(`2026-12-02-jurisdiction-engine-v2-design.md`). Legal statements are hypotheses until jurist review.

## Why

Site owners want two different heatmaps:

1. **Public heatmap** — how visitors use the public site (marketing pages). Exists today, consent-gated
   (analytics consent), purpose `statistics` → v2 `public_heatmap`.
2. **Product heatmap** — how logged-in users use the product itself (dashboards, settings, app flows).

Mixing them was a bug: on cortiq.se the tracker loaded on a public page and kept recording after an SPA
navigation into `/dashboard`, so the heatmap tab opened on an app page.

## Interim (done)

- Tracker 5.5.25 (#212): `excludePaths` now applies to every behavioural capture (heatmap clicks and scroll,
  interactions, form analytics, content views, link counts), checked at capture time, including SPA route
  changes. The heatmap tab starts on the home page.
- Old app rows on cortiq.se (`/dashboard`, `/auth`, `/tracking-check*`) are **deleted, never migrated** into
  product analytics: they were collected under the public-site consent, which does not cover the app.
- Other sites set their own `excludePaths` (e.g. app routes like `/investments`, `/modules`).

## Design

### Separate purposes

`public_heatmap` and `product_heatmap` are separate purposes in Engine v2, with separate decisions, logging,
retention and dashboard tabs. A row has exactly one purpose; no view mixes them.

### Route classification instead of path lists

```ts
type RouteCategory = 'public' | 'app' | 'auth';
```

- The site declares route patterns per category (settings + snippet config); `auth` (login, signup, password
  reset, callbacks) is **never** recorded by either heatmap.
- The tracker classifies the current route at capture time and tags the event; unknown routes default to
  `public` only if no app pattern exists, else to `auth` (not recorded) — fail closed.
- `excludePaths` stays as a manual override and is folded into the classification.

### Legal frame (hypotheses for jurist review)

- **Login ≠ consent.** Being logged in does not mean the user accepted product analytics.
- Own legal basis to be assessed per customer: contract (art. 6(1)(b)) is unlikely to cover analytics;
  legitimate interest (art. 6(1)(f)) with an LIA and an opt-out in the product is the expected route; consent
  where storage/read on the device needs it (LEK/ePrivacy, as for the public site).
- Employee users of a B2B customer: information duty and limits (jurist question 7 in the Engine v2 spec).
- Own DPA entry (purpose, categories, retention, sub-processors) before any customer turns it on.

### Data minimisation

- No form content, ever (same boundary as `form-analytics-boundary.test.mjs`).
- Masked elements: inputs, `[data-cortiq-mask]`, and text in app pages by default; coordinates and element
  selectors only.
- No user ID from the customer's app in heatmap rows; session-scoped only.
- Own retention (default shorter than public, e.g. 90 days), own deletion path.

### Dashboard

- Heatmap tab gets a "Public / Product" switch only when `product_heatmap` is enabled for the site; the
  screenshot behind the product heatmap is taken from a customer-provided URL/credentials-free snapshot, not by
  logging in as a user.

## Tests

- Route classification: public/app/auth, unknown routes, SPA navigation across categories.
- `auth` never captured; `app` captured only when `product_heatmap` permits.
- Public heatmap queries never return app rows and vice versa.
- Boundary test: no field values, masked text.

## Phases

| Phase | Content | Gate |
|---|---|---|
| Interim | 5.5.25 excludePaths fix, row cleanup | Done 2026-12-02 |
| 1 | Route classification (public/auth), public heatmap tagged `public_heatmap` | Engine v2 phase 1 |
| 2 | `product_heatmap` capture + tab | Jurist review, DPA entry, customer LIA |

## Out of scope

Session replay of app pages, user-level product analytics tied to app user IDs, migrating old rows.
