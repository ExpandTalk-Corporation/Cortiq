// Passage-level AI citability scoring — a TypeScript port of citability_scorer.py
// from the GEO audit toolkit (~/.claude/skills/geo/scripts). Deterministic: no LLM
// call. Scores how likely an AI answer engine is to quote a passage, 0–100:
//   answer-block quality 30 · self-containment 25 · structural readability 20 ·
//   statistical density 15 · uniqueness signals 10
// The language-bound patterns (definitions, pronouns, sources, transitions, units,
// first-hand signals) exist in English and Swedish. A page in any other language is
// scored with the English patterns and marked `reliable: false`: geo-analyze then leaves
// citability out of the overall score and asks for a manual check instead of a rewrite.

export type CitabilityLanguage = 'en' | 'sv';
export type PageLanguage = CitabilityLanguage | 'other';

export interface PassageScore {
  heading: string;
  wordCount: number;
  total: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  breakdown: {
    answerBlockQuality: number;
    selfContainment: number;
    structuralReadability: number;
    statisticalDensity: number;
    uniquenessSignals: number;
  };
  preview: string;
  /** What the passage has and lacks, per signal the fix brief gives advice on (score v6+). */
  signals?: PassageSignals;
}

/** Concrete per-passage evidence, so advice is only given for what a passage actually lacks. */
export interface PassageSignals {
  sentences: number;
  /** Sentences over 25 words: how many, and the first three (word count + opening words). */
  longSentenceCount: number;
  longSentences: { words: number; start: string }[];
  /** A definition anywhere, or an answer pattern (is/means/%/amount) in the first 60 words. */
  directAnswer: boolean;
  /** Numbers in the passage; "7 931" with a space, U+00A0 or U+202F between the groups is one number. */
  figures: number;
  /** Known organisations named in the passage. */
  namedSources: string[];
  /** "according to", "research shows", "enligt" … */
  sourcePhrase: boolean;
  /** Words that point outside the passage, most frequent first (up to five). */
  backRefs: { word: string; count: number }[];
  /** Share of such words, and the share under which the passage gets full points for it. */
  backRefShare: number;
  backRefLimit: number;
  example: boolean;
  firstHand: boolean;
}

export interface PageCitability {
  score: number;               // average passage score, 0–100
  passages: number;
  optimalLengthPassages: number; // 134–167 words
  gradeDistribution: Record<PassageScore['grade'], number>;
  top: PassageScore[];
  bottom: PassageScore[];
  /** Language the patterns were picked for; 'other' = scored with English patterns. */
  language: PageLanguage;
  /** How the language was decided: the page's <html lang>, or stop words in the passages. */
  languageSource: 'html_lang' | 'text';
  /** What <html lang> says (null = no attribute). Differs from `language` when the text clearly disagrees. */
  declaredLanguage: PageLanguage | null;
  /** false when the page language has no patterns: the score is a rough guide only. */
  reliable: boolean;
}

interface Patterns {
  definitions: RegExp[];
  answerFirst: RegExp[];          // signals of a direct answer in the first 60 words
  sources: RegExp;                // "according to", "research shows"
  pronouns: RegExp;               // words pointing outside the passage (global)
  transitions: RegExp;
  steps: RegExp;
  money: RegExp;                  // global
  units: RegExp;                  // number + countable noun (global)
  attribution: RegExp[];          // named source patterns
  firstHand: RegExp;
  examples: RegExp;
  tools: RegExp;
}

// Named sources are proper nouns and read the same in both languages.
const NAMED_SOURCES = /(?:Gartner|Forrester|McKinsey|Harvard|Stanford|MIT|Google|Microsoft|OpenAI|Anthropic|SCB|Eurostat|Statistiska centralbyrån)/;

const PATTERNS: Record<CitabilityLanguage, Patterns> = {
  en: {
    definitions: [
      /\b\w+\s+is\s+(?:a|an|the)\s/i,
      /\b\w+\s+refers?\s+to\s/i,
      /\b\w+\s+means?\s/i,
      /\b\w+\s+(?:can be |are )?defined\s+as\s/i,
      /\bin\s+(?:simple|other)\s+(?:terms|words)\s*,/i,
    ],
    answerFirst: [/\b(?:is|are|was|were|means?|refers?)\b/i, /\d+\s?%/, /\$[\d,]+/, /\d+\s+(?:million|billion|thousand)/i],
    sources: /(?:according to|research shows|studies? (?:show|indicate|suggest|found)|data (?:shows|indicates|suggests))/i,
    pronouns: /\b(?:it|they|them|their|this|that|these|those|he|she|his|her)\b/gi,
    transitions: /(?:first|second|third|finally|additionally|moreover|furthermore)/i,
    steps: /(?:\d+[.)]\s|\b(?:step|tip|point)\s+\d+)/i,
    money: /\$[\d,]+(?:\.\d+)?(?:\s*(?:million|billion|M|B|K))?/g,
    units: /(?<![\d.,])\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?\s+(?:users|customers|pages|sites|companies|businesses|people|percent|times|x\b)|(?<![\d.,])\d+(?:\.\d+)?\s+(?:users|customers|pages|sites|companies|businesses|people|percent|times|x\b)/gi,
    attribution: [/(?:according to|per|from|by)\s+[A-Z]/, NAMED_SOURCES, /\([A-Z][a-z]+(?:\s+\d{4})?\)/],
    firstHand: /(?:our (?:research|study|data|analysis|survey|findings)|we (?:found|discovered|analyzed|surveyed|measured))/i,
    examples: /(?:case study|for example|for instance|an example|example:|e\.g\.|in practice|real-world|hands-on)/i,
    tools: /(?:using|with|via|through)\s+[A-Z][a-z]+/,
  },
  // Swedish: same signals, Swedish wording. \b is ASCII-only in JS, so words that can start or end
  // with å/ä/ö use explicit (?<![\p{L}]) / (?![\p{L}]) boundaries with the u flag.
  sv: {
    definitions: [
      /(?<![\p{L}])[\p{L}]+\s+(?:är|var)\s+(?:en|ett|den|det)\s/iu,
      /(?<![\p{L}])[\p{L}]+\s+(?:avser|syftar\s+på|innebär|betyder)\s/iu,
      /(?<![\p{L}])[\p{L}]+\s+(?:kan\s+)?definieras\s+som\s/iu,
      /(?<![\p{L}])(?:enkelt|kort)\s+(?:sagt|uttryckt)\s*,/iu,
      /(?<![\p{L}])med\s+andra\s+ord\s*,/iu,
    ],
    answerFirst: [
      /(?<![\p{L}])(?:är|var|innebär|betyder|avser)(?![\p{L}])/iu,
      /\d+(?:,\d+)?\s?%/,
      /\d[\d\s]*(?:kr|kronor|SEK|EUR|euro|€)(?![\p{L}])/iu,
      /\d+(?:,\d+)?\s+(?:miljoner|miljarder|tusen)(?![\p{L}])/iu,
    ],
    sources: /(?<![\p{L}])(?:enligt|forskning\s+visar|studier\s+(?:visar|tyder\s+på|pekar\s+på)|undersökningar\s+visar|data\s+(?:visar|tyder\s+på)|siffror\s+från)(?![\p{L}])/iu,
    pronouns: /(?<![\p{L}])(?:den|det|de|dem|deras|dess|denna|detta|dessa|han|hon|hans|hennes)(?![\p{L}])/giu,
    transitions: /(?<![\p{L}])(?:för\s+det\s+första|för\s+det\s+andra|först|sedan|slutligen|dessutom|vidare|därutöver|till\s+sist)(?![\p{L}])/iu,
    steps: /(?:\d+[.)]\s|(?<![\p{L}])(?:steg|tips|punkt)\s+\d+)/iu,
    money: /\d[\d\s]*(?:,\d+)?\s?(?:kr|kronor|SEK|EUR|euro|€)(?![\p{L}])|(?:€|\$)\s?[\d\s,.]+/giu,
    units: /(?<![\d.,])\d{1,3}(?:\s\d{3})+(?:,\d+)?\s+(?:användare|kunder|sidor|sajter|webbplatser|företag|bolag|personer|procent|gånger|anställda|besökare)(?![\p{L}])|(?<![\d.,])\d+(?:,\d+)?\s+(?:användare|kunder|sidor|sajter|webbplatser|företag|bolag|personer|procent|gånger|anställda|besökare)(?![\p{L}])/giu,
    attribution: [/(?<![\p{L}])(?:enligt|från|av)\s+[A-ZÅÄÖ]/u, NAMED_SOURCES, /\([A-ZÅÄÖ][a-zåäö]+(?:\s+\d{4})?\)/u],
    firstHand: /(?<![\p{L}])(?:vår(?:a)?\s+(?:undersökning|studie|data|analys|enkät|mätning|resultat)|vi\s+(?:fann|upptäckte|analyserade|mätte|undersökte|såg))(?![\p{L}])/iu,
    examples: /(?<![\p{L}])(?:till\s+exempel|exempelvis|t\.\s?ex\.|(?:ett|som)\s+exempel|exempel:|i\s+praktiken|kundcase|fallstudie|på\s+riktigt)/iu,
    tools: /(?<![\p{L}])(?:med|via|genom|i)\s+[A-ZÅÄÖ][a-zåäö]+/u,
  },
};

const count = (re: RegExp, text: string) => (text.match(re) ?? []).length;

// One number: digit groups of three after a space, U+00A0 or U+202F (\s covers both) or a comma
// ("7 931", "7,931"), or a plain number with an optional decimal part ("4.2", "4,2", "2025").
const FIGURE = /(?<![\d.,])\d{1,3}(?:(?:\s|,)\d{3})+(?:[.,]\d+)?(?![\d])|(?<![\d.,])\d+(?:[.,]\d+)?/g;

/** Count of numbers in a text; thousands groups separated by a (non-breaking) space count once. */
export function countFigures(text: string): number {
  return count(FIGURE, text);
}

const NAMED_SOURCES_G = new RegExp(NAMED_SOURCES.source, 'g');
const LONG_SENTENCE = 25;

// Common short function words; a passage's language is the list with the most hits.
const STOP_WORDS: Record<CitabilityLanguage, Set<string>> = {
  en: new Set(['the', 'and', 'is', 'are', 'of', 'to', 'in', 'for', 'with', 'that', 'this', 'you', 'your', 'it', 'on', 'be', 'or', 'can', 'from', 'what']),
  sv: new Set(['och', 'är', 'att', 'det', 'som', 'en', 'ett', 'för', 'med', 'på', 'av', 'till', 'du', 'din', 'inte', 'har', 'kan', 'vi', 'om', 'eller', 'vad', 'från']),
};

/** Language of a text by stop-word hits; 'other' when neither list reaches 5 % of the words. */
export function detectLanguage(text: string): PageLanguage {
  const words = text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (words.length < 20) return 'other';
  const hits = { en: 0, sv: 0 };
  for (const w of words) {
    if (STOP_WORDS.en.has(w)) hits.en++;
    if (STOP_WORDS.sv.has(w)) hits.sv++;
  }
  const best: CitabilityLanguage = hits.sv > hits.en ? 'sv' : 'en';
  return hits[best] / words.length >= 0.05 ? best : 'other';
}

/** The primary subtag of <html lang="…">, mapped to a supported language, or null when absent. */
export function htmlLanguage(html: string): PageLanguage | null {
  const lang = html.match(/<html\b[^>]*\blang=["']?([a-zA-Z]{2,3})/i)?.[1]?.toLowerCase();
  if (!lang) return null;
  return lang === 'en' ? 'en' : lang === 'sv' ? 'sv' : 'other';
}

export function scorePassage(text: string, heading = '', language: CitabilityLanguage = 'en'): PassageScore {
  const p = PATTERNS[language];
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  // A sentence ends at . ! ? or at a line break: extractBlocks puts each paragraph and list item on its own
  // line, so list items without a full stop are not read as one long sentence. Fragments under three words
  // (list labels like "Verified") are not sentences and are left out of the length measures.
  const units = text.split(/[.!?]+|\n/).map((x) => x.trim()).filter(Boolean);
  const longEnough = units.filter((x) => x.split(/\s+/).length >= 3);
  const sentences = longEnough.length ? longEnough : units;

  // 1. Answer block quality (30)
  let abq = 0;
  const definition = p.definitions.some((re) => re.test(text));
  if (definition) abq += 15;
  const first60 = words.slice(0, 60).join(' ');
  const answerFirst = p.answerFirst.some((re) => re.test(first60));
  if (answerFirst) abq += 15;
  if (heading.trim().endsWith('?')) abq += 10;
  const clear = sentences.filter((s) => { const n = s.split(/\s+/).filter(Boolean).length; return n >= 5 && n <= 25; }).length;
  if (sentences.length) abq += Math.floor((clear / sentences.length) * 10);
  const sourcePhrase = p.sources.test(text);
  if (sourcePhrase) abq += 10;

  // 2. Self-containment (25)
  let sc = 0;
  // Swedish "den/det/de" double as articles, so the same ratio means less there: thresholds are doubled.
  const scale = language === 'sv' ? 2 : 1;
  const backRefMatches = text.match(p.pronouns) ?? [];
  const backRefShare = wordCount ? backRefMatches.length / wordCount : 0;
  if (wordCount >= 134 && wordCount <= 167) sc += 10;
  else if (wordCount >= 100 && wordCount <= 200) sc += 7;
  else if (wordCount >= 80 && wordCount <= 250) sc += 4;
  else if (wordCount >= 30 && wordCount <= 400) sc += 2;
  if (wordCount > 0) {
    const ratio = backRefShare;
    if (ratio < 0.02 * scale) sc += 8; else if (ratio < 0.04 * scale) sc += 5; else if (ratio < 0.06 * scale) sc += 3;
  }
  const properNouns = count(/(?<![\p{L}])\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+)*/gu, text);
  if (properNouns >= 3) sc += 7; else if (properNouns >= 1) sc += 4;

  // 3. Structural readability (20)
  let sr = 0;
  if (sentences.length) {
    const avg = wordCount / sentences.length;
    sr += avg >= 10 && avg <= 20 ? 8 : avg >= 8 && avg <= 25 ? 5 : 2;
  }
  if (p.transitions.test(text)) sr += 4;
  if (p.steps.test(text)) sr += 4;
  if (text.includes('\n')) sr += 4;

  // 4. Statistical density (15)
  let sd = 0;
  sd += Math.min(count(/\d+(?:[.,]\d+)?\s?%/g, text) * 3, 6);
  sd += Math.min(count(p.money, text) * 3, 5);
  sd += Math.min(count(p.units, text) * 2, 4);
  if (/\b20(?:2\d|1\d)\b/.test(text)) sd += 2;
  for (const re of p.attribution) if (re.test(text)) sd += 2;

  // 5. Uniqueness signals (10)
  let us = 0;
  const firstHand = p.firstHand.test(text);
  if (firstHand) us += 5;
  const example = p.examples.test(text);
  if (example) us += 3;
  if (p.tools.test(text)) us += 2;

  const breakdown = {
    answerBlockQuality: Math.min(abq, 30),
    selfContainment: Math.min(sc, 25),
    structuralReadability: Math.min(sr, 20),
    statisticalDensity: Math.min(sd, 15),
    uniquenessSignals: Math.min(us, 10),
  };
  const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
  const counted = sentences;
  const long = counted
    .map((x) => x.split(/\s+/).filter(Boolean))
    .filter((w) => w.length > LONG_SENTENCE);
  const refCounts = new Map<string, number>();
  for (const m of backRefMatches) refCounts.set(m.toLowerCase(), (refCounts.get(m.toLowerCase()) ?? 0) + 1);
  const signals: PassageSignals = {
    sentences: counted.length,
    longSentenceCount: long.length,
    longSentences: long.slice(0, 3).map((w) => ({ words: w.length, start: w.slice(0, 8).join(' ') + '…' })),
    directAnswer: definition || answerFirst,
    figures: countFigures(text),
    namedSources: [...new Set(text.match(NAMED_SOURCES_G) ?? [])],
    sourcePhrase,
    backRefs: [...refCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)
      .map(([word, n]) => ({ word, count: n })),
    backRefShare: Math.round(backRefShare * 1000) / 1000,
    backRefLimit: 0.02 * scale,
    example,
    firstHand,
  };
  const grade = total >= 80 ? 'A' : total >= 65 ? 'B' : total >= 50 ? 'C' : total >= 35 ? 'D' : 'F';
  return {
    heading,
    wordCount,
    total,
    grade,
    breakdown,
    preview: words.slice(0, 30).join(' ') + (wordCount > 30 ? '…' : ''),
    signals,
  };
}

// Numeric entities (&#160; &#xa0; &#8239; …) are decoded too: a number written "7&#160;931" must read as
// one number. Whitespace, including U+00A0 and U+202F, is then collapsed to one space.
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
const decode = (s: string) =>
  s.replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => codePoint(Number(d)))
    .replace(/&nbsp;|&nnbsp;|&NonBreakingSpace;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ').trim();

// Splits the main content into heading-delimited blocks, like the Python version:
// non-content elements are removed, then paragraphs and list items are grouped
// under the nearest preceding h1–h4, one per line. Blocks under MIN_PASSAGE_WORDS are skipped: cards,
// feature boxes and hero text are not passages an AI answer quotes (score model v8; v7 kept blocks of 20+ words).
// Paragraphs under five words are skipped (labels, captions); list items and table cells are kept
// whatever their length, so a short list ("Verified", "Hypothesis") stays part of the passage.
/** A heading-delimited block needs this many words to count (and be scored) as a passage. */
export const MIN_PASSAGE_WORDS = 60;

export function extractBlocks(html: string): { heading: string; content: string }[] {
  const body = html
    .replace(/<(script|style|noscript|nav|footer|header|aside|form|svg)\b[\s\S]*?<\/\1>/gi, ' ');
  const blocks: { heading: string; content: string }[] = [];
  let heading = 'Introduction';
  let paragraphs: string[] = [];
  const flush = () => {
    const combined = paragraphs.join('\n');
    if (combined.split(/\s+/).filter(Boolean).length >= MIN_PASSAGE_WORDS) blocks.push({ heading, content: combined });
    paragraphs = [];
  };
  for (const m of body.matchAll(/<(h[1-4]|p|li|td|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = decode(m[2]);
    if (/^h[1-4]$/i.test(m[1])) {
      flush();
      heading = text || heading;
    } else if (text && (/^(?:li|td)$/i.test(m[1]) || text.split(/\s+/).length >= 5)) {
      paragraphs.push(text);
    }
  }
  flush();
  return blocks;
}

// The page language comes from the passages' text when it is clearly English or Swedish (a template
// left at lang="en" on a Swedish site is common); otherwise from <html lang>; otherwise 'other'.
export function analyzeCitability(html: string): PageCitability {
  const blocks = extractBlocks(html);
  const declared = htmlLanguage(html);
  const detected = detectLanguage(blocks.map((b) => b.content).join(' '));
  const fromText = detected !== 'other' || declared === null;
  const language = fromText ? detected : declared;
  const patterns: CitabilityLanguage = language === 'other' ? 'en' : language;
  const scored = blocks.map((b) => scorePassage(b.content, b.heading, patterns));
  const gradeDistribution = { A: 0, B: 0, C: 0, D: 0, F: 0 };
  for (const s of scored) gradeDistribution[s.grade]++;
  const byScore = [...scored].sort((a, b) => b.total - a.total);
  return {
    score: scored.length ? Math.round(scored.reduce((a, s) => a + s.total, 0) / scored.length) : 0,
    passages: scored.length,
    optimalLengthPassages: scored.filter((s) => s.wordCount >= 134 && s.wordCount <= 167).length,
    gradeDistribution,
    top: byScore.slice(0, 5),
    bottom: byScore.slice(-5).reverse(),
    language,
    languageSource: fromText ? 'text' : 'html_lang',
    declaredLanguage: declared,
    reliable: language !== 'other',
  };
}
