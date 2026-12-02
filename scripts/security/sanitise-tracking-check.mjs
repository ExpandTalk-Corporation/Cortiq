// One-off cleanup for PR 0 (spec §15): sanitises Tracking Check observations and finding evidence stored before
// probe-side sanitisation. Dry run by default: prints counts only, never values.
//   node scripts/security/sanitise-tracking-check.mjs            # inventory (dry run, no writes)
//   node scripts/security/sanitise-tracking-check.mjs --apply    # write
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (never in a file in the repo).
import { sanitiseObservation, sanitiseFindingEvidence } from '../../supabase/functions/_shared/tracking-check/sanitise-observation.ts';

export function planCleanup({ observations, findings }) {
  const counts = { observationsChanged: 0, findingsChanged: 0, emailHits: 0 };
  const obs = [];
  for (const o of observations) {
    const data = sanitiseObservation(o.data);
    const after = JSON.stringify(data);
    if (after !== JSON.stringify(o.data)) { obs.push({ id: o.id, data }); counts.observationsChanged++; }
    counts.emailHits += (after.match(/~email/g) ?? []).length;
  }
  const fnd = [];
  for (const f of findings) {
    const evidence = sanitiseFindingEvidence(f.evidence);
    if (JSON.stringify(evidence) !== JSON.stringify(f.evidence)) { fnd.push({ id: f.id, evidence }); counts.findingsChanged++; }
  }
  return { observations: obs, findings: fnd, counts };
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
  for (const o of plan.observations) { const { error } = await db.from('tracking_check_observations').update({ data: o.data }).eq('id', o.id); if (error) throw error; }
  for (const f of plan.findings) { const { error } = await db.from('tracking_check_findings').update({ evidence: f.evidence }).eq('id', f.id); if (error) throw error; }
  console.log('applied');
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`) main().catch((e) => { console.error(e.message); process.exit(1); });
