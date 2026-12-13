// tests/foundation/sensitive-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalisePathPattern, matchesPathPattern, decisionsFor } from '../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import { pageSensitivity } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';

test('normalisePathPattern: lowercases, drops query/fragment, collapses slashes, rejects bad input', () => {
  assert.equal(normalisePathPattern('/Behandling/IVF?x=1#a'), '/behandling/ivf');
  assert.equal(normalisePathPattern('//a///b/'), '/a/b/');
  assert.equal(normalisePathPattern('/a/*/c'), '/a/*/c');
  assert.equal(normalisePathPattern('no-slash'), null);
  assert.equal(normalisePathPattern('/has space'), null);
  assert.equal(normalisePathPattern('/' + 'a'.repeat(200)), null);
  assert.equal(normalisePathPattern('/*/*/*/*'), null, 'max three wildcards');
  assert.equal(normalisePathPattern(''), null);
});

test('matchesPathPattern: trailing slash = prefix, * = one or more characters within the path, else exact', () => {
  assert.ok(matchesPathPattern('/behandling/', '/behandling/ivf'));
  assert.ok(matchesPathPattern('/behandling/', '/behandling'));
  assert.ok(!matchesPathPattern('/behandling/', '/behandlingar'));
  assert.ok(matchesPathPattern('/ivf', '/IVF/'));
  assert.ok(!matchesPathPattern('/ivf', '/ivf/pris'));
  assert.ok(matchesPathPattern('/klinik/*/abort', '/klinik/sthlm/abort'));
  assert.ok(!matchesPathPattern('/klinik/*/abort', '/klinik/abort'));
  assert.ok(!matchesPathPattern('/a.b', '/axb'), 'dots are literal');
});

test('decisionsFor: most specific pattern first', () => {
  const d = [
    { pattern: '/behandling/*', category: 'health', status: 'rejected' },
    { pattern: '/behandling/ivf', category: 'health', status: 'confirmed' },
    { pattern: '/behandling/', category: 'health', status: 'suggested' },
  ];
  assert.deepEqual(decisionsFor('/behandling/ivf', d).map((x) => x.pattern), ['/behandling/ivf', '/behandling/*', '/behandling/']);
});

test('pageSensitivity: a confirmed decision confirms the page as customer-sourced', () => {
  const s = pageSensitivity({ path: '/kontakt' }, null, [{ pattern: '/kontakt', category: 'health', status: 'confirmed' }]);
  assert.equal(s.level, 'confirmed');
  assert.equal(s.source, 'customer');
  assert.equal(s.category, 'health');
  assert.equal(s.term, null);
});

test('pageSensitivity: a rejected category drops the matching strong hits (Review Focus 3)', () => {
  const page = { path: '/blog/ivf-myths', title: 'IVF myths' };
  assert.equal(pageSensitivity(page, null).level, 'suggested');
  const s = pageSensitivity(page, null, [{ pattern: '/blog/', category: 'health', status: 'rejected' }]);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true, 'hits remain visible as check-manually');
});

test('pageSensitivity: a rejection for another category leaves the suggestion', () => {
  const s = pageSensitivity({ path: '/ivf' }, null, [{ pattern: '/ivf', category: 'trade_union', status: 'rejected' }]);
  assert.equal(s.level, 'suggested');
});

test('pageSensitivity: the preset wins over a rejection', () => {
  const s = pageSensitivity({ path: '/blog/' }, 'health', [{ pattern: '/blog/', category: 'health', status: 'rejected' }]);
  assert.equal(s.level, 'confirmed');
  assert.equal(s.source, 'preset');
});

test('pageSensitivity: suggested-status decisions change nothing', () => {
  const s = pageSensitivity({ path: '/om-oss' }, null, [{ pattern: '/om-oss', category: 'health', status: 'suggested' }]);
  assert.equal(s.level, 'none');
});

test('final review I-1: "/" is the home page only, never the whole site', () => {
  assert.ok(matchesPathPattern('/', '/'));
  assert.ok(!matchesPathPattern('/', '/ivf-behandling'));
  const s = pageSensitivity({ path: '/ivf-behandling', title: 'IVF' }, null, [{ pattern: '/', category: 'health', status: 'rejected' }]);
  assert.equal(s.level, 'suggested', 'rejecting the home page leaves other pages alone');
});

test('final review I-3: the most specific decision per category wins, a carve-out beats a broader confirm', () => {
  const d = [
    { pattern: '/clinic/', category: 'health', status: 'confirmed' },
    { pattern: '/clinic/blog/', category: 'health', status: 'rejected' },
  ];
  assert.notEqual(pageSensitivity({ path: '/clinic/blog/x' }, null, d).level, 'confirmed');
  assert.equal(pageSensitivity({ path: '/clinic/ivf' }, null, d).level, 'confirmed');
  const narrowConfirm = [
    { pattern: '/clinic/', category: 'health', status: 'rejected' },
    { pattern: '/clinic/ivf', category: 'health', status: 'confirmed' },
  ];
  assert.equal(pageSensitivity({ path: '/clinic/ivf' }, null, narrowConfirm).level, 'confirmed');
  const suggestedOnly = [
    { pattern: '/clinic/', category: 'health', status: 'confirmed' },
    { pattern: '/clinic/ivf', category: 'health', status: 'suggested' },
  ];
  assert.equal(pageSensitivity({ path: '/clinic/ivf' }, null, suggestedOnly).level, 'confirmed', 'a suggestion is not a decision');
});
