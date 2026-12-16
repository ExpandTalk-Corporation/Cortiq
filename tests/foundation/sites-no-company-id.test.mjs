import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// sites has no company_id column: the owner's user id is the company id (companies.id).
// A select of sites.company_id fails, supabase-js returns data = null, and callers then read
// "site not found" (ai-assistant answered every question with "Site not found or access denied").
// Read it as `company_id:user_id`, filter on user_id.

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test('no query reads or filters sites.company_id', () => {
  const offenders = [];
  for (const file of [...files('src'), ...files('supabase/functions')]) {
    if (file.includes(join('integrations', 'supabase', 'types.ts'))) continue;
    const src = readFileSync(file, 'utf8');
    // Each .from('sites') chain up to its terminating semicolon.
    for (const m of src.matchAll(/\.from\(\s*['"]sites['"]\s*\)[^;]*/g)) {
      const chain = m[0];
      const selects = [...chain.matchAll(/\.select\(\s*['"`]([^'"`]*)['"`]/g)].map((s) => s[1]);
      const badSelect = selects.some((cols) => /(^|[\s,(])company_id(?!\s*:)/.test(cols));
      const badFilter = /\.(eq|in|neq|is|match)\(\s*['"]company_id['"]/.test(chain);
      if (badSelect || badFilter) {
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(`${file}:${line}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `sites.company_id does not exist (use company_id:user_id):\n${offenders.join('\n')}`);
});
