// One-off cleanup for PR 0 (spec §15): sanitises Tracking Check observations and finding evidence stored before
// probe-side sanitisation. Dry run by default: prints counts only, never values.
//   node scripts/security/sanitise-tracking-check.mjs            # inventory (dry run, no writes)
//   node scripts/security/sanitise-tracking-check.mjs --apply    # write
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (never in a file in the repo).
import { pathToFileURL } from 'node:url';
import { sanitiseObservation, sanitiseFindingEvidence } from '../../supabase/functions/_shared/tracking-check/sanitise-observation.ts';

// Only *new* `~email` occurrences count: a row already carrying `~email` from an earlier run (idempotent
// re-run, or free text that happens to say "masked to ~email") must not inflate the count.
function countNewEmailHits(before, after) {
  const count = (s) => (s.match(/~email/g) ?? []).length;
  return Math.max(0, count(after) - count(before));
}

export function planCleanup({ observations, findings }) {
  const counts = { observationsChanged: 0, findingsChanged: 0, emailHits: 0 };
  const obs = [];
  for (const o of observations) {
    const data = sanitiseObservation(o.data);
    const before = JSON.stringify(o.data);
    const after = JSON.stringify(data);
    if (after !== before) { obs.push({ id: o.id, data }); counts.observationsChanged++; }
    counts.emailHits += countNewEmailHits(before, after);
  }
  const fnd = [];
  for (const f of findings) {
    const evidence = sanitiseFindingEvidence(f.evidence);
    const before = JSON.stringify(f.evidence);
    const after = JSON.stringify(evidence);
    if (after !== before) { fnd.push({ id: f.id, evidence }); counts.findingsChanged++; }
    counts.emailHits += countNewEmailHits(before, after);
  }
  return { observations: obs, findings: fnd, counts };
}

// Applies a plan against a Supabase-js-shaped client (anything with .from(table).update(obj).eq(col, id)).
// Stops at the first failed update and reports only safe fields — never the error message, which can hold
// the row's data (e.g. a constraint violation echoing a value back).
export async function applyPlan(db, plan) {
  const planned = plan.observations.length + plan.findings.length;
  let applied = 0;
  for (const o of plan.observations) {
    const { error } = await db.from('tracking_check_observations').update({ data: o.data }).eq('id', o.id);
    if (error) return { applied, planned, failedAt: 'observations', code: error.code ?? 'update_failed' };
    applied++;
  }
  for (const f of plan.findings) {
    const { error } = await db.from('tracking_check_findings').update({ evidence: f.evidence }).eq('id', f.id);
    if (error) return { applied, planned, failedAt: 'findings', code: error.code ?? 'update_failed' };
    applied++;
  }
  return { applied, planned };
}

async function main() {
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  const db = createClient(url, key, { auth: { persistSession: false } });
  const page = async (table, cols) => {
    const out = [];
    for (let from = 0; ; from += 500) {
      const { data, error } = await db.from(table).select(cols).order('id').range(from, from + 499);
      if (error) throw error;
      out.push(...data);
      if (data.length < 500) return out;
    }
  };
  const plan = planCleanup({ observations: await page('tracking_check_observations', 'id, data'), findings: await page('tracking_check_findings', 'id, evidence') });
  console.log(JSON.stringify(plan.counts));
  if (!process.argv.includes('--apply')) return;
  const result = await applyPlan(db, plan);
  console.log(JSON.stringify(result));
  if (result.failedAt) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
