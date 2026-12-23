// Citability v7 (2026-12-22, feedback from a pilot site): list items are their own lines, short list
// items stay in the passage, and "Ett exempel:" counts as an example. Fixtures are synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scorePassage, extractBlocks, analyzeCitability } from '../../supabase/functions/_shared/geo/citability.ts';

const page = `<html lang="sv"><body><main>
<h2>Så granskas uppgifterna</h2>
<p>Varje uppgift i registret får en av fyra statusar som visar hur väl den är kontrollerad.</p>
<ul><li>Belagt</li><li>Tolkning</li><li>Hypotes</li><li>Obelagt</li></ul>
<p>Statusen sätts av den som har granskat uppgiften och visas alltid bredvid uppgiften i registret.</p>
<p>När en uppgift kontrolleras igen kan statusen ändras, och den tidigare statusen sparas i historiken för posten.</p>
<p>Det gör att läsaren kan se både vad som gäller nu och hur bedömningen har förändrats över tid.</p>
<h2>Vad registret innehåller</h2>
<ul>
<li>7&#160;931 produkter med pris och lagerstatus</li>
<li>1&#160;204 butiker med adress och öppettider</li>
<li>312 leverantörer med kontaktuppgifter och avtal</li>
</ul>
<p>Alla poster går att söka på namn, ort och kategori i den publika sökningen.</p>
<p>Sökningen visar alltid när posten senast uppdaterades och vem som har lämnat uppgifterna till registret.</p>
<p>Den som hittar ett fel kan anmäla det direkt från posten, och anmälan granskas innan något ändras.</p>
</main></body></html>`;

test('extractBlocks keeps short list items, one per line', () => {
  const [first] = extractBlocks(page);
  assert.equal(first.heading, 'Så granskas uppgifterna');
  for (const w of ['Belagt', 'Tolkning', 'Hypotes', 'Obelagt']) assert.ok(first.content.split('\n').includes(w), w);
});

test('list items without a full stop are not read as one long sentence', () => {
  const blocks = extractBlocks(page);
  const counts = blocks[1];
  const s = scorePassage(counts.content, counts.heading, 'sv');
  assert.equal(s.signals.longSentenceCount, 0);
  assert.equal(s.signals.sentences, 6);
  assert.equal(s.signals.figures, 3);
});

test('a paragraph still needs a full stop to end a sentence', () => {
  const run = 'Det här är en mening som fortsätter och fortsätter utan punkt och blir till slut ganska lång för att den aldrig tar slut någonstans alls i hela texten';
  assert.equal(scorePassage(run, '', 'sv').signals.longSentenceCount, 1);
});

test('"Ett exempel:" and "an example" count as examples', () => {
  assert.equal(scorePassage('Ett exempel: en uppgift som kontrollerats igen flyttas från hypotes till belagt efter granskningen.', '', 'sv').signals.example, true);
  assert.equal(scorePassage('Here is an example of a record that was checked again and moved to verified status.', '', 'en').signals.example, true);
});

test('the page scores without throwing and keeps both passages', () => {
  const c = analyzeCitability(page);
  assert.equal(c.passages, 2);
  assert.equal(c.language, 'sv');
});
