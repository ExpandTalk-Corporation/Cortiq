// Grounding checks shared by every AI output (spec: no invented numbers, sources or URLs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateInsight, factTextErrors, renderFactTokens, factTokenRules,
} from '../../supabase/functions/_shared/insight-facts.ts';
import {
  stripUnknownUrls, urlAllowList, URL_REMOVED, checkAnswerNumbers, collectNumbers, markUnverified, answerNumbers,
  UNVERIFIED_MARK, FREE_TEXT_GROUNDING_RULES,
} from '../../supabase/functions/_shared/grounding.ts';

const period = { from: '2026-01-01', to: '2026-12-31' };
const facts = [
  { id: 'm1', label: 'Sessions', value: 4567, unit: 'count', source: 'get_kpi_monthly', period, formula: 'sum', rows: 12 },
  { id: 'm2', label: 'Sessions: change from previous year', value: 12.5, unit: 'percent', source: 'get_kpi_monthly', period, formula: '(a-b)/b', rows: 24 },
];

test('fact validator: a bare number is rejected', () => {
  const r = validateInsight({ title: 'Traffic up 40%', description: 'Sessions reached 5000.', actionItems: [] }, facts);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('"40%"')));
  assert.ok(r.errors.some((e) => e.includes('"5000."')));
});

test('fact validator: a cited fact is accepted and rendered server-side', () => {
  const insight = { title: 'Sessions grew', description: 'Sessions reached {{m1}}, {{m2}} on last year.', actionItems: ['Keep the GA4 setup'] };
  const r = validateInsight(insight, facts);
  assert.deepEqual(r, { ok: true, errors: [], factIds: ['m1', 'm2'] });
  assert.equal(renderFactTokens(insight.description, facts), 'Sessions reached 4,567, 12.5 % on last year.');
});

test('fact validator: an unknown token is rejected; free text may carry no token at all', () => {
  assert.deepEqual(factTextErrors(['See {{m9}}'], facts), ['unknown fact {{m9}}']);
  assert.deepEqual(factTextErrors(['No numbers here.'], facts), []);
});

test('the shared prompt rules forbid digits and invented sources', () => {
  const rules = factTokenRules('summary');
  assert.match(rules, /\{\{mN\}\}/);
  assert.match(rules, /Never write a digit/);
  assert.match(rules, /sources or URLs/);
  assert.match(FREE_TEXT_GROUNDING_RULES, /Never invent a URL/);
});

test('URL check: an invented URL is stripped, input URLs and the site domain stay', () => {
  const allow = urlAllowList([{ pages: [{ url: 'https://cited.example/report?x=1' }] }], ['https://www.mysite.se']);
  const text = 'See https://cited.example/report?x=1, https://mysite.se/pricing and https://www.gartner.com/en/study-2026. '
    + 'Also [this study](https://madeup.example/ai-traffic) and docs.vendor.io/guide.';
  const r = stripUnknownUrls(text, allow);
  assert.ok(r.text.includes('https://cited.example/report?x=1'));
  assert.ok(r.text.includes('https://mysite.se/pricing'));
  assert.ok(!r.text.includes('gartner.com'));
  assert.ok(!r.text.includes('madeup.example'));
  assert.ok(!r.text.includes('docs.vendor.io'));
  assert.ok(r.text.includes('[link removed: not in your data]. Also this study and ' + URL_REMOVED));
  assert.deepEqual(r.removed.sort(), ['docs.vendor.io/guide', 'https://madeup.example/ai-traffic', 'https://www.gartner.com/en/study-2026'].sort());
});

test('URL check: subdomains of the site count as the site; look-alike hosts do not', () => {
  const allow = urlAllowList([], ['mysite.se']);
  assert.equal(stripUnknownUrls('https://blog.mysite.se/a', allow).removed.length, 0);
  assert.equal(stripUnknownUrls('https://evilmysite.se/a', allow).removed.length, 1);
});

test('number check: numbers from tool results pass, invented ones fail', () => {
  const allowed = collectNumbers({ sessions: 12345, bounce_rate: 0.4237, top: [{ path: '/blog', views: 987 }], window: { since: '2026-11-01' } });
  assert.equal(checkAnswerNumbers('You had 12,345 sessions and a 42.4% bounce rate; /blog had 987 views since 2026-11-01.', allowed).ok, true);
  assert.equal(checkAnswerNumbers('Du hade 12 345 sessioner och 42,4 % avvisningsfrekvens.', allowed).ok, true);
  assert.equal(checkAnswerNumbers('That is 12.3k sessions.', allowed).ok, true);
  const bad = checkAnswerNumbers('Sessions grew 37% and the industry average is 2.5%.', allowed);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.unsupported.map((n) => n.raw), ['37%', '2.5%']);
});

test('number check: estimates, counting words, names and paths are not claims', () => {
  const allowed = collectNumbers({ sessions: 100 });
  assert.equal(checkAnswerNumbers('About 40 % more, ≈250 next month, ~3k later.', allowed).ok, true);
  assert.equal(checkAnswerNumbers('Here are the top 5 pages and 3 actions for GA4 and H1 tags on /blog/2026/post.', allowed).ok, true);
  assert.equal(checkAnswerNumbers('Down -15% from last week.', allowed).ok, false);
});

test('unsupported numbers are marked in place', () => {
  const text = 'Sessions grew 37% to 12,345.';
  const check = checkAnswerNumbers(text, [12345]);
  assert.equal(markUnverified(text, check.unsupported), `Sessions grew 37%${UNVERIFIED_MARK} to 12,345.`);
  assert.equal(answerNumbers('12,345').length, 1);
});

test('keepValid keeps valid items, retries once and records each dropped item once', async () => {
  const { keepValid } = await import('../../supabase/functions/_shared/grounding.ts');
  const check = (s) => ({ ok: !/\d/.test(s), errors: /\d/.test(s) ? ['bare number'] : [], factIds: [] });
  let retries = 0;
  const out = await keepValid(['ok fine', 'bad 5', 'worse 7'], check, async (errors) => {
    retries++;
    assert.deepEqual(errors, ['Item 2: bare number', 'Item 3: bare number']);
    return ['fixed', 'bad 5'];
  }, (s) => s.split(' ')[0]);
  assert.equal(retries, 1);
  assert.deepEqual(out.accepted.map((c) => c.item), ['ok fine', 'fixed']);
  assert.deepEqual(out.rejected.map((c) => c.item), ['worse 7', 'bad 5']);
  assert.equal(out.retried, true);
});

test('keepValid never retries when everything passes and survives a failing retry', async () => {
  const { keepValid } = await import('../../supabase/functions/_shared/grounding.ts');
  const check = (s) => ({ ok: !/\d/.test(s), errors: /\d/.test(s) ? ['bare number'] : [], factIds: [] });
  const clean = await keepValid(['a', 'b'], check, async () => { throw new Error('should not retry'); }, (s) => s);
  assert.equal(clean.retried, false);
  const failed = await keepValid(['a', 'b 1'], check, async () => { throw new Error('provider down'); }, (s) => s);
  assert.deepEqual(failed.accepted.map((c) => c.item), ['a']);
  assert.equal(failed.rejected.length, 1);
  assert.equal(failed.retryError, 'provider down');
});

test('keepValid records an item that fails in both passes once, with its retry version', async () => {
  const { keepValid } = await import('../../supabase/functions/_shared/grounding.ts');
  const check = (s) => ({ ok: !/\d/.test(s), errors: /\d/.test(s) ? ['bare number'] : [], factIds: [] });
  const out = await keepValid(['ok', 'bad 5'], check, async () => ['ok', 'bad 6'], (s) => s.split(' ')[0]);
  assert.deepEqual(out.accepted.map((c) => c.item), ['ok']);
  assert.deepEqual(out.rejected.map((c) => c.item), ['bad 6']);
});
