// Splits a log file into parts the import function can handle. The split depends only on the content, so importing the
// same file again after an interruption skips the parts that are already counted.
export function splitLog(content: string, format: 'combined' | 'json' | 'csv', maxLines = 20_000, maxChars = 4_000_000): string[] {
  let lines = content.split(/\r?\n/).filter((l) => l.trim());
  const header = format === 'csv' && /^"?timestamp"?\s*,/i.test(lines[0] ?? '') ? lines[0] : null;
  if (header) lines = lines.slice(1);
  const parts: string[] = [];
  let part: string[] = [];
  let chars = 0;
  const flush = () => {
    if (part.length) parts.push((header ? [header, ...part] : part).join('\n'));
    part = [];
    chars = 0;
  };
  for (const line of lines) {
    if (part.length >= maxLines || (part.length > 0 && chars + line.length > maxChars)) flush();
    part.push(line);
    chars += line.length + 1;
  }
  flush();
  return parts;
}
