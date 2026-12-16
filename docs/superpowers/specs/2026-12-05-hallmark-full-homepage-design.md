# Hallmark full redesign: homepage + site-wide type

Status: approved in chat 2026-12-05, awaiting spec review.
Follows the Hallmark polish (#221, #222). Skill: Hallmark v2.0.0, verb `redesign`, depth `full`.

## Goal

cortiq.se should read as a serious measurement tool (reference feel: Plausible, Linear), not a generated landing page.
Content, wiring, files and brand colours stay; type system and composition change.

## Before (recorded 2026-12-05, `.hallmark/before.*`, not committed)

- 0 FAIL / 0 WARN; 32 links, 0 fields, 1 page.
- Hero ends at 702 px of a 900 px viewport (44c), 198 px empty below it (79).
- 1153 words on one screen from y≈4400 (58): routing + markets + legal.
- 11 sections (59); h2 36 px under a 48 px hero head (78); four font weights (F19).
- Tracking Check preview table: 6 columns off-screen at 375 px (F25).
- Whole site set in JetBrains Mono, body copy included: long paragraphs read heavy.

## Keeps

- Hero photo (user: "jag gillar herobilden"), hero heading wording, both CTAs and their targets.
- Muted palette and blue accent tokens, unchanged.
- All copy in `src/components/home/copy.ts` and section components. Legal texts, disclaimers, consent and banner text
  are never reworded. Bot names still come from the registry (`marketing-bot-claims` test).
- All route and external links (the three hero-card in-page anchors go with the cards). No new third-party requests: fonts self-hosted (no visitor IP to a font CDN before consent).
- Section components stay files in `src/components/home/`; `src/pages/Index.tsx` stays the composer.

## 1. Type system (site-wide: public pages + dashboard)

| Role | Face | Weights | Why |
| --- | --- | --- | --- |
| Display (h1–h3) | Rethink Sans | 600, 700 | Tight grotesk; not a catalog theme face (checked) |
| Body / UI | IBM Plex Sans | 400, 500 (+600 for UI emphasis if needed, max 3) | Built for UI and data, tabular figures, full Swedish/latin-ext |
| Data | JetBrains Mono (kept) | 400, 500 | Figures, bot names, code, chart labels, wordmark |

- Signature: data is always mono. Large stat figures (AI traffic ratios) set in mono at display size.
- Tokens on `:root`: `--font-display`, `--font-body`, `--font-mono`. `body` uses `--font-body`; Tailwind gets
  `fontFamily.display`, `fontFamily.sans` (body), `fontFamily.mono`.
- Self-hosted woff2 in `public/fonts/`, latin + latin-ext subsets, variable files where the family ships one,
  `font-display: swap`, metric-matched fallback faces (`size-adjust`, ascent/descent/line-gap overrides),
  `font-synthesis: none`. Licence: SIL OFL for all three; OFL text committed next to the files.
- Scale: hero h1 ≈ 64 px (clamp down on mobile), section h2 ≈ 52 px, h3 ≈ 24 px. Measure ≈ 52–65ch for body.
- `.font-mono-*` helpers and every explicit `font-mono` class stay valid. Dashboard: body switches to Plex Sans;
  components that relied on mono for alignment (tables, KPI figures) get `font-mono` or `tabular-nums` explicitly.
- CSP: fonts are `'self'`, no `font-src` change expected; check `csp_reports` after deploy.

## 2. Hero

- Fills the first screen at 1280×800 (no gap to the fold); photo kept, composition rebalanced.
- Heading wording unchanged, Rethink Sans ≈ 64 px. Lead paragraph unchanged, narrower measure.
- "Free during beta" moves from a pill above the heading into the trust row under the CTAs.
- The four cards under the hero (Audience …) are removed: they repeat the sections below. Any link a card holds
  that no section or nav item also holds moves into the matching section (link count checked by the sweep).
- Consent banner unaffected.

## 3. Sections: 11 → 7

1. **AI traffic** — chart + three classes kept; stat row in mono at display size.
2. **Conversions** — lead pipeline kept.
3. **Tools** — Tracking Check + GTM Audit, same content, tighter layout.
4. **Consent & modes** — `ConsentSection` + `ModesSection` merged into one `<section>`: banner demo + banner points as
   today, the three measurement modes as a row under them (the language map stays on /markets/ only).
5. **Rules & markets** — `RoutingSection` + markets + "What works in every market" + `LegalSection` in one section with
   three tabs: *How the engine decides*, *Markets*, *Legal*. Tabs are real buttons (roving focus, `aria-selected`);
   all panels are in the prerendered HTML (hidden, not unmounted) so SEO and the bot-claims test still see the text.
   (The homepage market grid already stacks on phones; F25's off-screen table is the Tracking Check preview in
   Tools: its frame already clips with `overflow-hidden` inside an inert preview; the sweep confirms no page-level overflow.)
6. **Operations** — unchanged content.
7. **Closing CTA** — kept.

## Out of scope

New copy, new claims, new imagery, palette changes, other pages' layouts (they only get the new type),
dark-mode redesign (tokens must still work in dark).

## Verification

- Hallmark: hero review at 1280×800 / 1440×900 / 375; `sloplint --render --kept` against the before record
  (links ≥ 29: the three hero-card anchors pointed at sections on the same page and go with the cards), `.hallmark/compare.html`; stamp + critique updated in `src/index.css`.
- `npm run build` (ontology check, CSP hashes, SRI pin unaffected — tracker files untouched), `npm test`.
- Hydration check at trailing-slash URLs (`vite preview`), no React #418/#423.
- Manual dashboard pass: Overview, Analytics, AI traffic, Settings at 1440 and 375 for broken alignment.
- Deploy only on user OK: dist FTP, then `csp_reports` check.
