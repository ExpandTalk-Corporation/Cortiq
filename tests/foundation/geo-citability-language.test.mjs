// Citability is scored with English or Swedish patterns by page language; other languages are marked
// unreliable (geo-analyze leaves them out of the overall score). The fix brief is built from the audit only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scorePassage, analyzeCitability, detectLanguage, htmlLanguage,
} from '../../supabase/functions/_shared/geo/citability.ts';
import { buildFixBrief, recKey, FIX_BRIEF_DISCLAIMER } from '../../supabase/functions/_shared/geo/fix-brief.ts';

const SV_STRONG =
  'Agentisk hämtning är en förfrågan som en AI-assistent gör åt en användare i realtid. Enligt Cloudflare Radar 2026 ' +
  'stod sådana förfrågningar för 4,2 % av all AI-trafik i Sverige, och vi mätte 1 200 kunder under tre månader. ' +
  'Till exempel hämtar ChatGPT-User en sida när någon ställer en fråga, och svaret citerar sidan med länk. ' +
  'Skillnaden mot träningscrawlare är att varje hämtning motsvarar en verklig fråga från en person.';
const SV_WEAK =
  'Det här är något som vi tycker är bra och det kan vara bra för dem som vill det. De gör det ofta och det blir ' +
  'bättre när de gör det igen, så det är bra att det finns och att de kan använda det när de vill.';

test('citability sv: Swedish patterns score a strong Swedish passage well above a vague one', () => {
  const strong = scorePassage(SV_STRONG, 'Vad är en agentisk hämtning?', 'sv');
  const weak = scorePassage(SV_WEAK, '', 'sv');
  assert.ok(strong.total > weak.total + 25, `${strong.total} vs ${weak.total}`);
  assert.ok(strong.breakdown.answerBlockQuality >= 25, 'definition + answer-first + source');
  assert.ok(strong.breakdown.statisticalDensity >= 6, 'percent with comma, units, year, named source');
  assert.ok(strong.breakdown.uniquenessSignals >= 8, '"vi mätte" + "till exempel"');
});

test('citability sv: Swedish patterns beat English patterns on Swedish text', () => {
  assert.ok(scorePassage(SV_STRONG, '', 'sv').total > scorePassage(SV_STRONG, '', 'en').total + 10);
});

test('language: stop words decide en/sv; short or other text is "other"', () => {
  assert.equal(detectLanguage(SV_STRONG + ' ' + SV_WEAK), 'sv');
  assert.equal(detectLanguage('An agentic fetch is a request that an AI assistant makes for a user in real time, and it is the clearest sign of intent that you can measure on your own site.'), 'en');
  assert.equal(detectLanguage('kurz'), 'other');
  assert.equal(detectLanguage('Ein agentischer Abruf ist eine Anfrage, die ein KI-Assistent im Auftrag eines Nutzers in Echtzeit stellt, und er zeigt eine echte Absicht des Besuchers deutlich.'), 'other');
  assert.equal(htmlLanguage('<html lang="sv-SE">'), 'sv');
  assert.equal(htmlLanguage('<html class="x" lang=en>'), 'en');
  assert.equal(htmlLanguage('<html lang="de">'), 'other');
  assert.equal(htmlLanguage('<html>'), null);
});

const page = (lang, body) => `<html${lang ? ` lang="${lang}"` : ''}><body><h2>Rubrik</h2><p>${body}</p></body></html>`;

test('analyzeCitability: the text wins over a wrong <html lang>; another language is unreliable', () => {
  const wrongLang = analyzeCitability(page('en', SV_STRONG));
  assert.equal(wrongLang.language, 'sv');
  assert.equal(wrongLang.languageSource, 'text');
  assert.equal(wrongLang.declaredLanguage, 'en');
  assert.equal(wrongLang.reliable, true);

  const german = analyzeCitability(page('de', 'Ein agentischer Abruf ist eine Anfrage, die ein KI-Assistent im Auftrag eines Nutzers in Echtzeit stellt, und er zeigt eine echte Absicht.'));
  assert.equal(german.language, 'other');
  assert.equal(german.languageSource, 'html_lang');
  assert.equal(german.reliable, false);

  const noLang = analyzeCitability(page(null, SV_STRONG));
  assert.equal(noLang.declaredLanguage, null);
  assert.equal(noLang.language, 'sv');
});

const audit = (over = {}) => ({
  url: 'https://example.se/tjanster/', created_at: '2026-12-21T10:00:00Z', score_version: 3,
  overall_score: 52, content_score: 70, technical_score: 60, schema_score: 0, crawler_score: 80, freshness_score: 0,
  citability_score: 35,
  citability_details: {
    passages: 4, optimalLengthPassages: 0, language: 'sv', reliable: true,
    bottom: [{ heading: 'Om oss', wordCount: 80, total: 28, grade: 'F', preview: 'Vi hjälper företag',
      breakdown: { answerBlockQuality: 5, selfContainment: 6, structuralReadability: 12, statisticalDensity: 0, uniquenessSignals: 0 } }],
  },
  findings: {
    title: 'Example – SEO-verktyg', metaDescription: 'SEO-verktyg för svenska företag.',
    keyLinks: [{ text: 'Priser', url: 'https://example.se/priser/' }],
  },
  recommendations: [
    { key: 'llms_missing', priority: 'medium', category: 'AI access', issue: 'No llms.txt file found', fix: 'Create /llms.txt.' },
    { key: 'schema_missing', priority: 'high', category: 'Schema', issue: 'No schema.org markup found', fix: 'Add JSON-LD.' },
  ],
  schema_types: [], crawler_access: {},
  ...over,
});

test('fix brief: tasks sorted by priority with found/change/check, drafts from the page only', () => {
  const md = buildFixBrief(audit());
  assert.ok(md.indexOf('No schema.org markup found') < md.indexOf('No llms.txt file found'), 'high before medium');
  assert.match(md, /\*\*Check:\*\* Run `curl -sI https:\/\/example\.se\/llms\.txt`/);
  assert.match(md, /- \[Priser\]\(https:\/\/example\.se\/priser\/\): TODO: verify/);
  assert.match(md, /"@type": "Organization"/);
  assert.match(md, /TODO: verify legal or brand name/);
  assert.match(md, /"X är …"/, 'Swedish rewrite hints');
  assert.match(md, /Never invent facts/);
  assert.ok(md.includes(FIX_BRIEF_DISCLAIMER));
  assert.doesNotMatch(md, /will be cited|guarantee(?:s|d)? (?:a )?citation/i);
});

test('fix brief: older audits without keys or language still work', () => {
  const old = audit({
    score_version: 2,
    citability_details: { passages: 2, optimalLengthPassages: 0, bottom: [] },
    findings: { title: '' },
    recommendations: [{ priority: 'high', category: 'Crawlers', issue: 'GPTBot blocked in robots.txt', fix: 'Allow it.' }],
  });
  assert.equal(recKey(old.recommendations[0]), 'crawlers_blocked');
  const md = buildFixBrief(old);
  assert.match(md, /older score model/);
  assert.match(md, /robots\.txt` and check the groups/);
});

test('fix brief: unsupported language → citability not scored, no rewrite section', () => {
  const md = buildFixBrief(audit({ citability_details: { passages: 3, optimalLengthPassages: 0, language: 'other', reliable: false, bottom: [] } }));
  assert.match(md, /\| Citability \| not scored \|/);
  assert.doesNotMatch(md, /## Passages to rewrite/);
});
