# Hallmark full homepage redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Switch cortiq.se (public pages + dashboard) to a three-face type system and recompose the homepage from 11 to 7 sections with a fold-filling hero.

**Architecture:** Fonts are self-hosted woff2 with metric-matched fallbacks, exposed as CSS tokens (`--font-display`, `--font-body`, `--font-mono`) and Tailwind families. Homepage sections stay one file each in `src/components/home/`; two merges (Consent + Modes, Routing + Markets + Legal into a tabbed section) and the hero rework happen there. Foundation tests (`node --test`) pin the type system and the new structure; Hallmark's sloplint render tier checks layout.

**Tech Stack:** React 18, TypeScript, Vite SSR prerender, Tailwind, shadcn/Radix Tabs, node:test.

**Spec:** `docs/superpowers/specs/2026-12-05-hallmark-full-homepage-design.md`

Work in `C:\Users\Lenovo\projects\cortiq\.claude\worktrees\hallmark-full`, branch `design/hallmark-full-home`. Dev server: `npx vite --port 8091 --strictPort` (may already run).

## Global Constraints

- Faces: display **Rethink Sans** 600/700; body **IBM Plex Sans** 400/500 (600 only for UI emphasis); data **JetBrains Mono** 400/500. Max three weights per face.
- Fonts self-hosted in `public/fonts/`; never Google Fonts or any font CDN (visitor IP before consent). OFL licence texts committed.
- `font-display: swap`, metric-matched fallback faces, `font-synthesis: none`.
- Scale: hero h1 ≈ 64 px, section h2 ≈ 52 px, h3 ≈ 24 px; body measure 52–65ch.
- Copy is never reworded: every string in `tests/foundation/home-visuals.test.mjs` `REVIEWED` stays word for word; legal texts, disclaimers, consent/banner text unchanged. Bot names only via the registry.
- Palette tokens unchanged. Hero photo kept.
- No customer names, sites or IDs anywhere. Code and comments in English.
- Commits end with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.
- No push, PR, FTP or deploy without the user's OK.
- After `npm run build`, revert the plugin zip if only line endings changed (`git checkout -- wordpress-plugin/*.zip public/*.zip` after checking `git diff --stat`).

## Review Focus

1. **Swedish and extended-Latin glyphs** (å ä ö, Ł, ő) must render in all three faces — latin-ext subsets are loaded with correct `unicode-range` (Task 1 test).
2. **Hidden tab panels must stay in the prerendered HTML**, or SEO and `marketing-bot-claims` lose text (Task 7 test + `dist/index.html` grep).
3. **Dashboard numbers in tables must not jitter** once body leaves mono: tables use tabular figures (Task 2 test).
4. **Keyboard users on the tabs**: arrow keys move between tabs, the "routing per country" link inside Legal switches to the engine tab (Task 7).
5. **Hero at 375 px and in dark mode**: text stays readable, photo order unchanged, trust row wraps cleanly (Task 4 + Task 8 screenshots).

---

### Task 1: Self-hosted faces and type tokens (site-wide)

**Files:**
- Create: `public/fonts/rethink-sans-latin.woff2`, `public/fonts/rethink-sans-latin-ext.woff2`, `public/fonts/ibm-plex-sans-latin.woff2`, `public/fonts/ibm-plex-sans-latin-ext.woff2`, `public/fonts/OFL-rethink-sans.txt`, `public/fonts/OFL-ibm-plex-sans.txt`
- Modify: `src/index.css:15-33` (font-face block), `src/index.css:46-47` (tokens), `src/index.css:279-285` (body)
- Modify: `tailwind.config.ts:21-23`
- Test: `tests/foundation/site-type.test.mjs`

**Interfaces:**
- Produces: CSS tokens `--font-display`, `--font-body`, `--font-mono`; Tailwind classes `font-display`, `font-sans` (body), `font-mono`.

- [ ] **Step 1: Write the failing test** — `tests/foundation/site-type.test.mjs`

```js
// Site-wide type: three self-hosted faces, tokens on :root, no font CDN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const css = read('src/index.css');

const FACES = [
  { family: 'Rethink Sans', file: 'rethink-sans' },
  { family: 'IBM Plex Sans', file: 'ibm-plex-sans' },
  { family: 'JetBrains Mono', file: 'jetbrains-mono' },
];

test('every face is self-hosted in latin and latin-ext with swap', () => {
  for (const { family, file } of FACES) {
    for (const subset of ['latin', 'latin-ext']) {
      assert.ok(existsSync(new URL(`public/fonts/${file}-${subset}.woff2`, root)), `${file}-${subset}.woff2 missing`);
      const re = new RegExp(`font-family: '${family}';[^}]*font-display: swap;[^}]*url\\('/fonts/${file}-${subset}\\.woff2'\\)[^}]*unicode-range: U\\+${subset === 'latin' ? '0000-00FF' : '0100-02BA'}`);
      assert.match(css, re, `${family} ${subset} @font-face`);
    }
  }
});

test('OFL licence ships next to the new faces', () => {
  for (const f of ['OFL-rethink-sans.txt', 'OFL-ibm-plex-sans.txt']) {
    assert.match(read(`public/fonts/${f}`), /SIL OPEN FONT LICENSE/i);
  }
});

test('metric-matched fallbacks exist for the display and body faces', () => {
  for (const name of ['Rethink Sans Fallback', 'IBM Plex Sans Fallback']) {
    const re = new RegExp(`font-family: '${name}';[^}]*src: local\\('Arial'\\)[^}]*size-adjust: [\\d.]+%;[^}]*ascent-override: [\\d.]+%;[^}]*descent-override: [\\d.]+%;[^}]*line-gap-override: [\\d.]+%`);
    assert.match(css, re, name);
  }
});

test('tokens on :root and body uses the body face', () => {
  assert.match(css, /--font-display: 'Rethink Sans', 'Rethink Sans Fallback', ui-sans-serif, sans-serif;/);
  assert.match(css, /--font-body: 'IBM Plex Sans', 'IBM Plex Sans Fallback', ui-sans-serif, sans-serif;/);
  assert.match(css, /--font-mono: 'JetBrains Mono'/);
  assert.match(css, /body \{[^}]*font-family: var\(--font-body\);[^}]*font-synthesis: none;/);
  assert.match(css, /h1,\s*h2,\s*h3 \{[^}]*font-family: var\(--font-display\);/);
  const tw = read('tailwind.config.ts');
  assert.match(tw, /display: 'var\(--font-display\)'/);
  assert.match(tw, /sans: 'var\(--font-body\)'/);
  assert.match(tw, /mono: 'var\(--font-mono\)'/);
});

test('no font CDN anywhere in the shell', () => {
  for (const f of ['index.html', 'src/index.css']) {
    assert.doesNotMatch(read(f), /fonts\.googleapis|fonts\.gstatic|api\.fontshare|use\.typekit/);
  }
});
```

- [ ] **Step 2: Run it, expect FAIL**

Run: `node --test tests/foundation/site-type.test.mjs`
Expected: FAIL on `rethink-sans-latin.woff2 missing`.

- [ ] **Step 3: Copy the font files and licences** (packages already unpacked in the scratchpad; re-run `npm pack @fontsource-variable/rethink-sans @fontsource-variable/ibm-plex-sans` there if missing — never add them to `package.json`)

```bash
S=/c/Users/Lenovo/AppData/Local/Temp/claude/C--Users-Lenovo-projects-cortiq/71825823-4a50-42df-ab47-c27b6853953c/scratchpad/fonts
cp $S/fontsource-variable-rethink-sans-5.3.0/files/rethink-sans-latin-wght-normal.woff2 public/fonts/rethink-sans-latin.woff2
cp $S/fontsource-variable-rethink-sans-5.3.0/files/rethink-sans-latin-ext-wght-normal.woff2 public/fonts/rethink-sans-latin-ext.woff2
cp $S/fontsource-variable-ibm-plex-sans-5.3.0/files/ibm-plex-sans-latin-wght-normal.woff2 public/fonts/ibm-plex-sans-latin.woff2
cp $S/fontsource-variable-ibm-plex-sans-5.3.0/files/ibm-plex-sans-latin-ext-wght-normal.woff2 public/fonts/ibm-plex-sans-latin-ext.woff2
cp $S/fontsource-variable-rethink-sans-5.3.0/LICENSE public/fonts/OFL-rethink-sans.txt
cp $S/fontsource-variable-ibm-plex-sans-5.3.0/LICENSE public/fonts/OFL-ibm-plex-sans.txt
```

Check `.gitignore`/`public/.htaccess` do not block `.txt` or `.woff2` under `/fonts/` (JetBrains Mono woff2 already served from there).

- [ ] **Step 4: Compute fallback metrics** — scratchpad script, `fontkit` packed into the scratchpad only:

```bash
cd $S && npm i --no-save --prefix . fontkit >/dev/null && node -e '
const fk=require("./node_modules/fontkit");
const ARIAL={upm:2048,avg:904}; // Arial xAvgCharWidth (capsize metrics)
for (const f of ["fontsource-variable-rethink-sans-5.3.0/files/rethink-sans-latin-wght-normal.woff2","fontsource-variable-ibm-plex-sans-5.3.0/files/ibm-plex-sans-latin-wght-normal.woff2"]) {
  const font=fk.openSync(f); const upm=font.unitsPerEm; const os2=font["OS/2"];
  const size=(os2.xAvgCharWidth/upm)/(ARIAL.avg/ARIAL.upm);
  const pct=(v)=>(Math.abs(v)/upm/size*100).toFixed(2)+"%";
  console.log(f.split("/")[0], "size-adjust:",(size*100).toFixed(2)+"%","ascent:",pct(font.hhea.ascent),"descent:",pct(font.hhea.descent),"lineGap:",pct(font.hhea.lineGap));
}'
```

Use the printed values in Step 5.

- [ ] **Step 5: Write the CSS** — replace the JetBrains comment + two `@font-face` blocks at the top of `src/index.css` (keep the Hallmark stamp lines above them) with:

```css
/* Three faces, all SIL Open Font License 1.1 (licences in /fonts/), self-hosted so the site makes no
   third-party request (a font CDN would receive every visitor's IP before consent).
   Variable fonts: one file per subset covers every weight used. Rethink Sans = headings,
   IBM Plex Sans = body and UI, JetBrains Mono = figures, bot names, code and the wordmark. */
@font-face { font-family: 'Rethink Sans'; font-style: normal; font-weight: 400 800; font-display: swap;
  src: url('/fonts/rethink-sans-latin-ext.woff2') format('woff2');
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }
@font-face { font-family: 'Rethink Sans'; font-style: normal; font-weight: 400 800; font-display: swap;
  src: url('/fonts/rethink-sans-latin.woff2') format('woff2');
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
@font-face { font-family: 'IBM Plex Sans'; font-style: normal; font-weight: 100 700; font-display: swap;
  src: url('/fonts/ibm-plex-sans-latin-ext.woff2') format('woff2');
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }
@font-face { font-family: 'IBM Plex Sans'; font-style: normal; font-weight: 100 700; font-display: swap;
  src: url('/fonts/ibm-plex-sans-latin.woff2') format('woff2');
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
/* (keep the two existing JetBrains Mono @font-face blocks here unchanged) */
/* Metric-matched fallbacks (values from the fonts' OS/2 + hhea tables vs Arial) so the swap does not reflow the fold. */
@font-face { font-family: 'Rethink Sans Fallback'; src: local('Arial'); size-adjust: <S>%; ascent-override: <A>%; descent-override: <D>%; line-gap-override: <L>%; }
@font-face { font-family: 'IBM Plex Sans Fallback'; src: local('Arial'); size-adjust: <S>%; ascent-override: <A>%; descent-override: <D>%; line-gap-override: <L>%; }
```

(`<S>/<A>/<D>/<L>` = the numbers printed in Step 4; the test rejects anything that is not a number.)

Tokens (replace lines 46–47):

```css
    /* Type: three self-hosted faces (see @font-face above) */
    --font-display: 'Rethink Sans', 'Rethink Sans Fallback', ui-sans-serif, sans-serif;
    --font-body: 'IBM Plex Sans', 'IBM Plex Sans Fallback', ui-sans-serif, sans-serif;
    --font-mono: 'JetBrains Mono', 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
```

Body (in `@layer base`):

```css
  body {
    @apply bg-background text-foreground;
    font-family: var(--font-body);
    font-synthesis: none;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  h1,
  h2,
  h3 {
    font-family: var(--font-display);
    letter-spacing: -0.015em;
  }
```

(`font-feature-settings: 'liga' off` moves off `body`; the `.font-mono-*` helpers keep it.)

`tailwind.config.ts`:

```ts
			fontFamily: {
				display: 'var(--font-display)',
				sans: 'var(--font-body)',
				mono: 'var(--font-mono)',
			},
```

- [ ] **Step 6: Run the test, expect PASS**

Run: `node --test tests/foundation/site-type.test.mjs`
Expected: 5 pass.

- [ ] **Step 7: Wordmark stays mono** — `grep -rn "CortIQ" src/components/PublicNavigation.tsx src/components/PublicFooter.tsx` and make sure the wordmark element carries `font-mono` (add the class if it relied on body). Check http://localhost:8091/ shows Plex body, Rethink headings, mono wordmark.

- [ ] **Step 8: Commit**

```bash
git add public/fonts src/index.css tailwind.config.ts tests/foundation/site-type.test.mjs src/components/PublicNavigation.tsx src/components/PublicFooter.tsx
git commit -m "feat(type): self-hosted Rethink Sans + IBM Plex Sans, mono kept for data

Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: Tabular figures and dashboard pass

**Files:**
- Modify: `src/index.css` (`@layer base`)
- Modify: dashboard components found in Step 4 (only where alignment breaks)
- Test: `tests/foundation/site-type.test.mjs` (append)

**Interfaces:**
- Consumes: tokens from Task 1.

- [ ] **Step 1: Append failing test**

```js
test('tables and data figures use tabular numbers', () => {
  assert.match(css, /table,\s*\.tabular \{[^}]*font-variant-numeric: tabular-nums;/);
});
```

- [ ] **Step 2: Run, expect FAIL** — `node --test tests/foundation/site-type.test.mjs`

- [ ] **Step 3: Add to `@layer base` in `src/index.css`**

```css
  /* Plex Sans has tabular figures; columns of numbers line up without falling back to mono. */
  table,
  .tabular {
    font-variant-numeric: tabular-nums;
  }
```

- [ ] **Step 4: Manual dashboard pass** — log in on http://localhost:8091/dashboard and check Overview, Analytics, AI traffic, Measurement health, Settings at 1440 and 375. For any KPI figure or column that now misaligns or wraps, add `tabular` (figures) or `font-mono` (IDs, keys, code) to that element. List each file changed in the commit body. If nothing breaks, say so in the commit body.

- [ ] **Step 5: Run all foundation tests** — `npm run test:foundation`, expect PASS.

- [ ] **Step 6: Commit** — `git commit -am "feat(type): tabular figures for tables and data; dashboard pass" ` (+ trailer).

---

### Task 3: Heading scale

**Files:**
- Modify: `src/components/home/SectionHeader.tsx`
- Modify: `src/components/home/ClosingCta.tsx:9`
- Test: `tests/foundation/home-visuals.test.mjs` (append)

**Interfaces:**
- Produces: `SectionHeader` unchanged props `{ title: string; intro: string }`; h2 class `text-4xl md:text-[3.25rem] font-display font-bold leading-[1.08] text-balance`.

- [ ] **Step 1: Append failing test**

```js
test('section heads use the display face at ~52 px', () => {
  for (const f of ['SectionHeader.tsx', 'ClosingCta.tsx']) {
    assert.match(read(HOME + f), /<h2 className="[^"]*md:text-\[3\.25rem\][^"]*font-display/, f);
  }
});
```

- [ ] **Step 2: Run, expect FAIL** — `node --test tests/foundation/home-visuals.test.mjs`

- [ ] **Step 3: Implement**

`SectionHeader.tsx`:

```tsx
export const SectionHeader = ({ title, intro }: { title: string; intro: string }) => (
  <div className="max-w-3xl mx-auto text-center mb-12">
    <h2 className="text-4xl md:text-[3.25rem] font-display font-bold leading-[1.08] mb-5 text-balance">{title}</h2>
    <p className="text-lg text-muted-foreground leading-relaxed max-w-[62ch] mx-auto text-pretty">{intro}</p>
  </div>
);
```

`ClosingCta.tsx` line 9: `<h2 className="text-4xl md:text-[3.25rem] font-display font-bold leading-[1.08] mb-4 text-balance">Know what kind of traffic you have</h2>`

Sub-heads in sections (`<h3 className="text-2xl font-bold …">` in AiTrafficSection, RoutingSection): leave size, they inherit `font-display` from the base rule.

- [ ] **Step 4: Run, expect PASS**; **Step 5: Commit** `style(home): 52 px display section heads`.

---

### Task 4: Hero fills the fold; cards removed; beta in the trust row

**Files:**
- Modify: `src/components/home/HeroSection.tsx`
- Modify: `src/components/home/copy.ts:216-225` (remove `HERO_QUESTIONS`, keep the three `*_ID` exports — sections still use them as anchors)
- Modify: `tests/foundation/home-visuals.test.mjs` (replace test `each hero card links to a section that carries its anchor`)

**Interfaces:**
- Consumes: `font-display` (Task 1).
- Produces: no `HERO_QUESTIONS` export. `AI_TRAFFIC_ID`, `CONVERSIONS_ID`, `CONSENT_ID` stay.

Note on links: the three cards were in-page anchors to sections directly below; they move nowhere (spec: a link moves only if no section holds it — these point *at* sections). The sweep's link floor is therefore 32 − 3 = 29 route/external links.

- [ ] **Step 1: Replace the hero-card test with**

```js
test('the hero has no card row; beta sits in the trust row; it fills the first screen', () => {
  const hero = read(HOME + 'HeroSection.tsx');
  assert.doesNotMatch(hero, /HERO_QUESTIONS|<Badge/);
  assert.doesNotMatch(read(HOME + 'copy.ts'), /HERO_QUESTIONS/);
  assert.match(hero, /<li[^>]*>[\s\S]{0,200}Free during beta<\/li>/);
  assert.match(hero, /min-h-\[calc\(100svh-4rem\)\]/);
  assert.match(hero, /<h1 className="[^"]*font-display[^"]*xl:text-\[4rem\]/);
  // anchors stay on the sections for nav and external links
  assert.match(read(HOME + 'AiTrafficSection.tsx'), /<section id=\{AI_TRAFFIC_ID\}/);
  assert.match(read(HOME + 'AttributionSection.tsx'), /<section id=\{CONVERSIONS_ID\}/);
  assert.match(read(HOME + 'ConsentSection.tsx'), /<section id=\{CONSENT_ID\}/);
});
```

- [ ] **Step 2: Run, expect FAIL** — `node --test tests/foundation/home-visuals.test.mjs`

- [ ] **Step 3: Implement `HeroSection.tsx`** — keep imports for the photo, Button, Link and icons `ArrowRight, ShieldCheck, Shield, Cookie, Code`; add `Sparkles` from lucide-react; drop `Badge`, `ArrowDown`, `HERO_QUESTIONS`. Return a single `<section>` (no fragment, no card row):

```tsx
// Hero: one full-bleed photo that fills the first screen under the 4rem nav. Its left edge fades to
// --hero-surface, so a gradient in the same colour keeps the copy readable. The beta note sits in the trust row.
export function HeroSection() {
  return (
    <section className="relative overflow-hidden border-b bg-hero-surface flex flex-col xl:flex-row xl:items-center xl:min-h-[calc(100svh-4rem)]">
      {/* <picture> … unchanged … </picture> */}
      {/* gradient div unchanged, but w-[55%] */}
      <div className="container mx-auto relative z-10 w-full px-4 pt-12 pb-12 xl:py-24">
        <div className="max-w-2xl xl:max-w-[36rem] text-center xl:text-left mx-auto xl:mx-0">
          <h1 className="font-display text-[2.5rem] md:text-6xl xl:text-[4rem] font-bold leading-[1.02] tracking-[-0.025em] mb-6 text-foreground text-balance">
            Understand more. Convert better. Respect privacy.
          </h1>
          <p className="text-lg md:text-xl text-foreground/80 mb-8 leading-relaxed max-w-[52ch] mx-auto xl:mx-0">
            Measure your audience, see which AI agents visit and why, and find where your tags stop counting conversions, with consent and
            privacy controls built in. EU-hosted.
          </p>
          {/* CTA row unchanged */}
          <ul className="mt-6 flex flex-wrap justify-center xl:justify-start gap-x-6 gap-y-2 text-sm font-medium text-foreground/70">
            <li className="flex items-center"><Sparkles className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />Free during beta</li>
            <li className="flex items-center"><Shield className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />EU-hosted</li>
            <li className="flex items-center"><Cookie className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />Cookieless mode</li>
            <li className="flex items-center"><Code className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />REST API + MCP</li>
          </ul>
        </div>
      </div>
    </section>
  );
}
```

Keep the `<picture>`/`<img>` block and the CTA `<div>` exactly as they are now (copy them across verbatim). Remove `HERO_QUESTIONS` from `copy.ts`.

- [ ] **Step 4: Run tests, expect PASS** — `npm run test:foundation`

- [ ] **Step 5: Look** — screenshots at 1280×800, 1440×900, 375 (`node ~/.claude/skills/hallmark/scripts/sloplint.mjs src/index.css --genre modern-minimal --render --url http://localhost:8091/` with `HALLMARK_PUPPETEER` and `CHROME_PATH` set as in the before run). Hero bottom edge must meet the fold at 1280×800 and 1440×900; trust row must wrap to ≤2 lines at 375. Check dark mode (`document.documentElement.classList.add('dark')`) once.

- [ ] **Step 6: Commit** `feat(home): hero fills the first screen; card row removed, beta in trust row`.

---

### Task 5: AI traffic figures in mono at display size

**Files:**
- Modify: `src/components/home/AiTrafficSection.tsx` (REGIONS card value, the "1 in 33" lead line)
- Test: `tests/foundation/home-visuals.test.mjs` (append)

- [ ] **Step 1: Append failing test**

```js
test('AI traffic figures are set in mono at display size (data is always mono)', () => {
  const ai = read(HOME + 'AiTrafficSection.tsx');
  assert.match(ai, /<div className="[^"]*font-mono[^"]*text-5xl[^"]*tabular[^"]*">\{r\.value\}<\/div>/);
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement** — REGIONS card value:

```tsx
<div className="font-mono text-4xl md:text-5xl font-medium tracking-tight tabular text-foreground">{r.value}</div>
```

Replace `<Card>` wrappers of REGIONS with a bordered row so the figures read as a measurement strip, not four cards:

```tsx
<dl className="grid sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x border-y">
  {REGIONS.map((r) => (
    <div key={r.label} className="px-6 py-8">
      <dt className="sr-only">{r.label}</dt>
      <dd>
        <div className="font-mono text-4xl md:text-5xl font-medium tracking-tight tabular text-foreground">{r.value}</div>
        <p className="mt-3 text-sm font-medium text-foreground">{r.label}</p>
        <p className="mt-1 text-sm text-muted-foreground">{r.compare}</p>
      </dd>
    </div>
  ))}
</dl>
```

(Adjust the test regex if the `<div>` attribute order differs; the assertion is: mono + text-5xl + tabular on the value.) Remove the `Card`/`CardContent` import only if nothing else in the file uses it (the category cards still do).

- [ ] **Step 4: PASS** (`npm run test:foundation` — REVIEWED strings untouched); **Step 5: Commit** `style(home): AI traffic figures as a mono measurement strip`.

---

### Task 6: Consent and modes in one section

**Files:**
- Modify: `src/components/home/ModesSection.tsx` → export `MeasurementModes` (a `<div>`, no `<section>`)
- Modify: `src/components/home/ConsentSection.tsx` (render `<MeasurementModes />` under the grid)
- Modify: `src/pages/Index.tsx` (drop `ModesSection`)
- Test: `tests/foundation/home-visuals.test.mjs` (append)

**Interfaces:**
- Produces: `export function MeasurementModes(): JSX.Element` from `ModesSection.tsx`.

- [ ] **Step 1: Append failing test**

```js
test('measurement modes live inside the consent section', () => {
  assert.match(read(HOME + 'ConsentSection.tsx'), /<MeasurementModes \/>/);
  assert.doesNotMatch(read(HOME + 'ModesSection.tsx'), /<section/);
  assert.doesNotMatch(read('src/pages/Index.tsx'), /ModesSection/);
});
```

- [ ] **Step 2: FAIL**

- [ ] **Step 3: Implement** — `ModesSection.tsx`: rename `ModesSection` → `MeasurementModes`, replace the outer `<section className="pb-20 px-4"><div className="container mx-auto max-w-6xl">` with `<div className="mt-16">` (one closing `</div>` less), h3 becomes `<h3 className="mb-6 text-center text-2xl font-bold">Three ways to measure visitors</h3>`. The `<details>` with `{m.text}` stays (existing test). In `ConsentSection.tsx` import `{ MeasurementModes } from "./ModesSection"` and render `<MeasurementModes />` after the grid `</div>`, inside the container. In `Index.tsx` remove the import and `<ModesSection />`.

- [ ] **Step 4: PASS**; **Step 5: Commit** `feat(home): consent and measurement modes in one section`.

---

### Task 7: Rules & markets — one tabbed section

**Files:**
- Create: `src/components/home/RulesMarketsSection.tsx`
- Modify: `src/components/home/RoutingSection.tsx` → exports `RoutingFlowPanel` and `MarketsPanel` (no `<section>`)
- Modify: `src/components/home/LegalSection.tsx` → exports `LegalPanel({ onShowRouting }: { onShowRouting: () => void })` (no `<section>`)
- Modify: `src/pages/Index.tsx`
- Modify: `tests/foundation/home-routing.test.mjs:60` and `:74` (structure assertions)
- Modify: `tests/foundation/home-visuals.test.mjs` (append)

**Interfaces:**
- Consumes: `Tabs, TabsList, TabsTrigger, TabsContent` from `@/components/ui/tabs`; `ROUTING_ID`, `ROUTING_HEADER` from `./copy`.
- Produces: `export function RulesMarketsSection()`; tab values `"engine" | "markets" | "legal"`.

- [ ] **Step 1: Update/append tests**

In `home-routing.test.mjs` replace the Index order assertion with:

```js
  // 2026-12-05: routing, markets and legal became one tabbed section (Hallmark full redesign).
  assert.match(read('src/pages/Index.tsx'), /<ConsentSection \/>\s*<RulesMarketsSection \/>\s*<OperationsSection \/>/);
```

(`RoutingSection.tsx` keeps `<MarketGrid />` and `{ROUTING_LOGGED_LINE}`, so the other assertions stand.)

Append to `home-visuals.test.mjs`:

```js
test('rules, markets and legal share one section; every panel stays in the HTML', () => {
  const src = read(HOME + 'RulesMarketsSection.tsx');
  assert.match(src, /<section id=\{ROUTING_ID\}/);
  for (const v of ['engine', 'markets', 'legal']) assert.match(src, new RegExp(`<TabsContent value="${v}" forceMount`));
  assert.match(src, /data-\[state=inactive\]:hidden/);
  assert.match(src, /<LegalPanel onShowRouting=/);
  for (const f of ['RoutingSection.tsx', 'LegalSection.tsx']) assert.doesNotMatch(read(HOME + f), /<section/, f);
});
```

Also update `reviewed legal text sits in details` only if it breaks (it reads `LegalSection.tsx` for `<Faq\b` — still true).

- [ ] **Step 2: FAIL** — `npm run test:foundation`

- [ ] **Step 3: `RoutingSection.tsx`** — split the body: `RoutingFlowPanel` returns the `<figure>…</figure>` block unchanged; `MarketsPanel` returns a fragment with the "Markets the engine knows" h3, `{ROUTING_LOGGED_LINE}` paragraph, map+grid grid, and the "What works in every market today" h3 + `<WorksToday />`, unchanged. Remove the `<section>`, container and `<SectionHeader>` (it moves to the new file). Keep the top comment.

- [ ] **Step 4: `LegalSection.tsx`** — `export function LegalPanel({ onShowRouting }: { onShowRouting: () => void })` returns the inner `<div className="mx-auto max-w-4xl">` content unchanged, except the routing link:

```tsx
Rules per country and what applies today:{" "}
<a href={`#${ROUTING_ID}`} onClick={(e) => { e.preventDefault(); onShowRouting(); }} className="text-primary hover:underline">routing per country</a>.
```

Drop the `<section>` wrapper and the "How we read the rules" heading row (the tab label carries it; keep the `Scale` icon import only if used).

- [ ] **Step 5: Create `RulesMarketsSection.tsx`**

```tsx
import { useRef, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SectionHeader } from "./SectionHeader";
import { MarketsPanel, RoutingFlowPanel } from "./RoutingSection";
import { LegalPanel } from "./LegalSection";
import { ROUTING_HEADER, ROUTING_ID } from "./copy";

// Routing, markets and legal in one section. Every panel is force-mounted and only hidden, so the prerendered
// HTML (SEO, the marketing bot-claims test) keeps all text; Radix gives the tabs arrow-key navigation.
type Tab = "engine" | "markets" | "legal";

export function RulesMarketsSection() {
  const [tab, setTab] = useState<Tab>("engine");
  const list = useRef<HTMLDivElement>(null);
  const showRouting = () => {
    setTab("engine");
    list.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <section id={ROUTING_ID} className="py-20 px-4 bg-muted/30 border-y scroll-mt-16">
      <div className="container mx-auto max-w-6xl">
        <SectionHeader {...ROUTING_HEADER} />
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <div ref={list} className="mb-10 flex justify-center scroll-mt-24">
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger value="engine">How the engine decides</TabsTrigger>
              <TabsTrigger value="markets">Markets</TabsTrigger>
              <TabsTrigger value="legal">How we read the rules</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="engine" forceMount className="data-[state=inactive]:hidden"><RoutingFlowPanel /></TabsContent>
          <TabsContent value="markets" forceMount className="data-[state=inactive]:hidden"><MarketsPanel /></TabsContent>
          <TabsContent value="legal" forceMount className="data-[state=inactive]:hidden"><LegalPanel onShowRouting={showRouting} /></TabsContent>
        </Tabs>
      </div>
    </section>
  );
}
```

(Tab label "How we read the rules" reuses the existing heading text instead of new copy.)

- [ ] **Step 6: `Index.tsx`** — remove `LegalSection`, `RoutingSection` imports/usages; import `RulesMarketsSection`; order: Hero, AiTraffic, Attribution, Tools, Consent, RulesMarkets, Operations, ClosingCta.

- [ ] **Step 7: PASS** — `npm run test:foundation`

- [ ] **Step 8: Prerender check** — `npm run build`, then:

```bash
grep -c "Markets the engine knows" dist/index.html   # expect 1
grep -c "CortIQ gives you the tools. The site operator makes the final legal assessment." dist/index.html  # expect ≥1
```

Revert zip churn per Global Constraints. Keyboard check in the browser: Tab to the tab list, ←/→ moves, Enter on "routing per country" in Legal switches to the engine tab.

- [ ] **Step 9: Commit** `feat(home): routing, markets and legal as one tabbed section`.

---

### Task 8: Hallmark sweep, stamp and full verification

**Files:**
- Modify: `src/index.css:1-14` (stamp, critique, waivers)

- [ ] **Step 1: Render sweep against the before record**

```bash
HALLMARK_PUPPETEER="C:/Users/Lenovo/AppData/Local/Temp/claude/C--Users-Lenovo-projects-cortiq/71825823-4a50-42df-ab47-c27b6853953c/scratchpad/pp" CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe" node ~/.claude/skills/hallmark/scripts/sloplint.mjs src/index.css --genre modern-minimal --render --kept --url http://localhost:8091/
```

Expected: 0 FAIL; links ≥ 29 (see Task 4 note); 44c/79 (hero fold), 58 (words per screen), 59 (section count), 78 (h2 size) cleared. Open `.hallmark/compare.html` and look at before/after at 1280, 1440, 375. Fix any new FAIL/WARN before continuing. F25 (Tracking Check preview table off-screen at 375): `ToolPreview` in `src/components/home/ToolsSection.tsx:19` already clips with `overflow-hidden` inside an inert, `aria-hidden` frame. Check the 375 screenshot: if nothing shows outside the window and the page has no horizontal scroll (`document.documentElement.scrollWidth === 375`), record it as `answered F25 · clipped inside an inert preview frame`; if it does spill, add `max-w-full` to the `BrowserFrame` root and re-run.

- [ ] **Step 2: Update the stamp** at the top of `src/index.css`: `checked: <date> · … · redesign: full v2.0.0`, fixed list from the sweep, new critique line (score each axis honestly, name the weakest). Replace `answered F19` (now three faces, ≤3 weights each), `answered F25` (per Step 1) and `answered F26` entries with what the sweep reports; keep waivers 39b, 26b, 72, 81 if still relevant; drop 2b/49b only if their findings no longer fire.

- [ ] **Step 3: Full checks**

```bash
npm run test:foundation
npm run build
npx vite preview --port 8092 --strictPort   # open http://localhost:8092/ and /privacy/ (trailing slash), console: no React #418/#423
```

Revert zip churn. Check `/privacy/`, `/gtm-audit/`, `/markets/` render with the new faces and nothing overflows at 375.

- [ ] **Step 4: Commit** `docs(hallmark): stamp for the full redesign`.

- [ ] **Step 5: Hand off to the user** (Swedish): what changed, before/after screenshots path, sweep result, dashboard notes from Task 2. Ask before push/PR; deploy (dist FTP from `<worktree>/dist` contents, then `csp_reports`) only on OK.
