import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normHost, matchSite } from '../../supabase/functions/_shared/tracking-check/site-match.ts';

test('normHost: scheme, www, port, case, IDN', () => {
  assert.equal(normHost('https://WWW.Clinic.example:8443/x'), 'clinic.example');
  assert.equal(normHost('www.clinic.example'), 'clinic.example');
  assert.equal(normHost('båtar.example'), 'xn--btar-qoa.example');
  assert.equal(normHost('not a host'), null);
});

test('matchSite: exactly one match, else null (Review Focus 1 and 2)', () => {
  const sites = [{ id: '1', domain: 'www.clinic.example' }, { id: '2', domain: 'other.example' }];
  assert.equal(matchSite(sites, 'https://clinic.example/')?.id, '1');
  assert.equal(matchSite(sites, 'https://shop.clinic.example/'), null, 'subdomain is another site');
  assert.equal(matchSite([...sites, { id: '3', domain: 'clinic.example' }], 'https://clinic.example/'), null, 'ambiguous');
  assert.equal(matchSite([], 'https://clinic.example/'), null);
  assert.equal(matchSite([{ id: '4', domain: 'båtar.example' }], 'https://xn--btar-qoa.example/')?.id, '4');
});
