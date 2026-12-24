// Is this answer the page, or a bot check shown instead of it? One rule for uptime, the link check and the crawler probe.
// Pure and linear: the HTML comes from any site, so nothing here may backtrack over it.

// The install snippet, the WordPress plugin and self-hosted copies all leave one of these in the HTML.
const SNIPPET = /cortiqConfig|<script\b[^>]*\bsrc=["'][^"']*cortiq/i;
export const hasSnippet = (html: string): boolean => SNIPPET.test(html);

// Bot challenges and walls that answer our fetch differently from a visitor.
const CHALLENGE = /cf-chl|challenges\.cloudflare\.com|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha-delivery\.com|verify you are human/i;
// Only an interstitial says these; a Turnstile or captcha field in an ordinary form does not.
const INTERSTITIAL = /cf-chl|Just a moment\.\.\.|Attention Required! \| Cloudflare/i;
const CHALLENGE_MAX_WORDS = 60;

/** Removes comments, scripts, styles and templates in one pass. */
export function dropBlocks(html: string): string {
  const ends: Record<string, string> = { '<!--': '-->', '<script': '</script', '<style': '</style', '<template': '</template' };
  const lower = html.toLowerCase();
  let out = '', pos = 0;
  for (const m of lower.matchAll(/<!--|<script\b|<style\b|<template\b/g)) {
    if (m.index < pos) continue;
    out += html.slice(pos, m.index);
    const end = lower.indexOf(ends[m[0]], m.index + m[0].length);
    if (end < 0) return out;                 // never closed: a browser reads nothing after it either
    pos = end + ends[m[0]].length;
  }
  return out + html.slice(pos);
}

/**
 * True when the answer is a bot check instead of the page. A page that loads with 2xx and only carries a captcha widget
 * (contact form, sign-in) is the real page: it has the CortIQ snippet, or more text than a challenge page has.
 */
export function isChallengePage(status: number, body: string): boolean {
  if (!CHALLENGE.test(body)) return false;
  if (status < 200 || status >= 300 || INTERSTITIAL.test(body)) return true;
  if (hasSnippet(body)) return false;
  const text = dropBlocks(body).replace(/<[^>]{0,1000}>?/g, ' ');
  return (text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) < CHALLENGE_MAX_WORDS;
}
