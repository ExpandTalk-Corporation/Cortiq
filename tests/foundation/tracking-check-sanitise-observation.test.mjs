import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitiseObservation, sanitiseFindingEvidence } from '../../supabase/functions/_shared/tracking-check/sanitise-observation.ts';
import { buildProbeSource, sanitiseProbeOutput } from '../../supabase/functions/_shared/tracking-check/browser-probe.js';
import { makeSanitiser } from '../../supabase/functions/_shared/tracking-check/url-sanitise.js';
import { emailParams } from '../../supabase/functions/_shared/tracking-check/assess/signals.ts';
import { assess } from '../../supabase/functions/_shared/tracking-check/assess/index.ts';
import { req, st, page, site } from './tracking-check-fixtures.mjs';

const LEAK = /cid=1\.2|anna@example\.se|anna%40|secret-token/;

const browserObs = () => ({
  url: 'https://a.example/thanks?order=secret-token', cmp: 'cortiq', forms: [],
  states: [{ state: 'accept', method: 'adapter', status: 200, bannerSeen: true, challenge: false, enhancedConversions: false, error: 'failed at https://a.example/?t=secret-token',
    cookies: [{ name: '_ga', domain: '.a.example' }], storageKeys: [], consentCommands: [],
    requests: [{ url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&cid=1.2&dl=https%3A%2F%2Fa.example%2F%3Fe%3Danna%2540example.se', type: 'xhr', initiator: 'https://www.googletagmanager.com/gtm.js?id=GTM-ABCD12&gtm_auth=secret-token' }],
    cspViolations: [{ blockedUrl: 'https://px.example/p?uid=secret-token', directive: 'img-src' }],
    scripts: [{ url: 'https://cdn.example/a.js?k=secret-token', integrity: null, crossorigin: null }] }],
});

test('stored browser observation carries no query values, emails or tokens', () => {
  assert.doesNotMatch(JSON.stringify(sanitiseObservation(browserObs())), LEAK);
});

test('fetch observation: hops and URLs sanitised, our test values kept', () => {
  const o = sanitiseObservation({ requestedUrl: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', hops: [{ url: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', status: 200 }],
    finalUrl: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', finalStatus: 200, paramsLost: [], csp: null, challenge: false, error: null });
  assert.doesNotMatch(JSON.stringify(o), LEAK);
  assert.match(o.finalUrl, /gclid=TC_GCLID_TEST/);
});

test('email-in-URL detection still works on sanitised URLs', () => {
  const sanitised = sanitiseObservation(browserObs()).states[0].requests[0].url;
  assert.deepEqual(emailParams(sanitised), ['dl']);
});

test('finding evidence details are sanitised', () => {
  const e = sanitiseFindingEvidence({ pages: ['/thanks'], details: ['gtm: https://cdn.example/a.js?k=secret-token'] });
  assert.deepEqual(e.details, ['gtm: https://cdn.example/a.js?k=~']);
});

test('the probe source sanitises before returning', () => {
  const src = buildProbeSource();
  assert.match(src, /makeSanitiser/);
  assert.match(src, /sanitiseProbeOutput\(/);
});

// The per-state field list (requests/cspViolations/scripts/error) is kept independently in browser-probe.js's
// sanitiseProbeOutput (must stay self-contained to serialise into the probe) and this file's sanitiseState
// (fix 4: cross-referenced from both sides). This guards against the two drifting apart on well-formed input.
test('the probe-side and server-side sanitisers agree on the same browser observation (fix 4)', () => {
  assert.deepEqual(sanitiseProbeOutput(browserObs(), makeSanitiser()), sanitiseObservation(browserObs()));
});

// The brief's `sampleSite` export does not exist in tracking-check-fixtures.mjs (only req/fetchOk/st/page/site/POLICY
// are exported there — confirmed by reading the file and grepping the repo). Built an equivalent inline fixture from
// those real exports instead, covering a Consent Mode signal (gcs/gcd), an email-in-URL leak to a third party, a CSP
// violation and a third-party script: enough surface for assessSignals/assessConsent/assessCsp/assessCoverage/
// assessParameters to all produce findings whose verdicts must not move when the observation is sanitised first.
const targetSite = () => site('target', [
  page('/', {
    states: [
      st('none', { requests: [req('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&cid=1.2')] }),
      st('reject', { requests: [req('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&cid=1.3')] }),
      st('accept', { requests: [req('https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G111&gcd=13r3r3r3r1&cid=1.4')] }),
    ],
  }),
  page('/thanks', {
    states: [
      st('none'),
      st('reject'),
      st('accept', {
        requests: [req('https://px.example/p?uid=secret-token&email=anna%40example.se', 'image')],
        cspViolations: [{ blockedUrl: 'https://px.example/p?uid=secret-token', directive: 'img-src' }],
        scripts: [{ url: 'https://cdn.example/a.js?k=secret-token', integrity: null, crossorigin: null }],
      }),
    ],
  }),
]);

test('assessment verdicts are the same on raw and sanitised observations', () => {
  const raw = targetSite();
  const clean = { ...raw, pages: raw.pages.map((p) => ({ ...p, fetch: p.fetch && sanitiseObservation(p.fetch), browser: p.browser && sanitiseObservation(p.browser) })) };
  const key = (fs) => fs.map((f) => `${f.checkKey}:${f.status}`).sort();
  assert.deepEqual(key(assess({ mode: 'policy', target: clean, baseline: null, policy: null })), key(assess({ mode: 'policy', target: raw, baseline: null, policy: null })));
});

// Spec 2026-12-12 §4.1: the page's own title and h1, max 200 characters, sanitised like excerpts.
test('page meta: emails, phone numbers and long IDs masked; capped at 200; invalid lang and policy dropped', () => {
  const { sanitisePageMeta } = makeSanitiser();
  const m = sanitisePageMeta({
    title: 'Book IVF – call +46 70 123 45 67 or anna@example.se',
    h1: `Order ${'a1'.repeat(15)} ${'x'.repeat(300)}`,
    lang: ' sv-SE ', referrerPolicy: 'unsafe-url',
  });
  assert.equal(m.title, 'Book IVF – call ~ or ~email');
  assert.ok(m.h1.startsWith('Order ~ x'));
  assert.equal(m.h1.length, 200);
  assert.equal(m.lang, 'sv-se');
  assert.equal(m.referrerPolicy, 'unsafe-url');
  assert.deepEqual(sanitisePageMeta({ title: '   ', h1: 42, lang: 'not a lang!', referrerPolicy: 'always' }),
    { title: null, h1: null, lang: null, referrerPolicy: null });
  assert.equal(sanitisePageMeta(null), null);
  assert.equal(sanitisePageMeta('x'), null);
});

test('page meta: a personal identity number and a JWT in a title are masked', () => {
  const { sanitisePageText } = makeSanitiser();
  assert.equal(sanitisePageText('Patient 19800101-1234 results'), 'Patient ~ results');
  assert.doesNotMatch(sanitisePageText('Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc'), /eyJ/);
  assert.equal(sanitisePageText('Fertility treatment'), 'Fertility treatment');
});

test('stored browser observation: page meta sanitised on both sides, in parity', () => {
  const obs = () => ({ ...browserObs(), pageMeta: { title: 'Mail anna@example.se', h1: 'Call 070-123 45 67', lang: 'en', referrerPolicy: 'no-referrer-when-downgrade' } });
  const server = sanitiseObservation(obs());
  assert.doesNotMatch(JSON.stringify(server), LEAK);
  assert.equal(server.pageMeta.h1, 'Call ~');
  assert.deepEqual(sanitiseProbeOutput(obs(), makeSanitiser()), server);
});

test('identifier verdicts pass through both sanitisers unchanged (names and booleans only)', () => {
  const ids = [{ name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true }];
  const obs = () => ({ ...browserObs(), states: browserObs().states.map((s) => ({ ...s, identifiers: ids })) });
  assert.deepEqual(sanitiseObservation(obs()).states[0].identifiers, ids);
  assert.deepEqual(sanitiseProbeOutput(obs(), makeSanitiser()), sanitiseObservation(obs()));
});

// I-2: a storage-key/cookie name is published verbatim in the public risk section (RiskSectionView), so it must be
// masked exactly like page text — not passed through — and both sanitisers must agree.
test('I-2: an identifier name carrying an email or a long token is masked, identically on both sides, and capped at 100', () => {
  const longHex = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'; // 40 hex chars
  const ids = [
    { name: `user_anna@example.se_${longHex}`, domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
    { name: 'x'.repeat(300), domain: null, kind: 'cookie', longLived: true, highEntropy: true },
  ];
  const obs = () => ({ ...browserObs(), states: browserObs().states.map((s) => ({ ...s, identifiers: ids })) });
  const server = sanitiseObservation(obs()).states[0].identifiers;
  const probe = sanitiseProbeOutput(obs(), makeSanitiser()).states[0].identifiers;
  assert.deepEqual(probe, server);
  assert.doesNotMatch(server[0].name, /anna@example\.se|a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2/);
  assert.equal(server[1].name.length, 100);
});

test('an observation without pageMeta gets none added (older probe sources)', () => {
  assert.equal('pageMeta' in sanitiseObservation(browserObs()), false);
  assert.equal('pageMeta' in sanitiseProbeOutput(browserObs(), makeSanitiser()), false);
});
