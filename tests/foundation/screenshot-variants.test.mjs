import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CAPTURABLE_VARIANTS, CONSENT_BANNER_SELECTORS, hideConsentBannerCss, screenshotKey, screenshotRequestExtras,
} from '../../supabase/functions/_shared/screenshot-variants.ts';

test('clean keeps the old device key so existing screenshots still load', () => {
  assert.equal(screenshotKey('desktop', 'clean'), 'desktop');
  assert.equal(screenshotKey('mobile', 'banner'), 'mobile:banner');
  assert.equal(screenshotKey('all', 'logged_in'), 'all:logged_in');
});

test('only the clean variant hides banners, and it hides the CortIQ banner', () => {
  const css = screenshotRequestExtras('clean').addStyleTag[0].content;
  assert.match(css, /#crtq-consent-banner/);
  assert.match(css, /display: none !important/);
  assert.deepEqual(screenshotRequestExtras('banner'), {});
});

test('the CortIQ banner ids in the selector list match consent-banner.js', () => {
  const banner = readFileSync(new URL('../../public/consent-banner.js', import.meta.url), 'utf8');
  for (const sel of CONSENT_BANNER_SELECTORS.filter((s) => s.startsWith('#crtq-'))) {
    assert.ok(banner.includes(`'${sel.slice(1)}'`), `${sel} not found in consent-banner.js`);
  }
  assert.ok(hideConsentBannerCss().length < 20_000, 'browser-service caps style tags at 20 000 chars');
});

test('logged-in screenshots are upload only', () => {
  assert.ok(!CAPTURABLE_VARIANTS.includes('logged_in'));
});
