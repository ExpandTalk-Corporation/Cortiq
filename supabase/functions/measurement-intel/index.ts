import { createClient } from '../_shared/supabase.ts';
import { runOnce } from '../_shared/measurement-intel/run.ts';
import { SupabaseStore } from '../_shared/measurement-intel/supabase-store.ts';

// Hourly from pg_cron (x-cron-secret, checked against a vault secret; verify_jwt is off in config.toml).
// Measurement Intelligence in shadow mode (spec 2026-12-16 §7.4, §14.2): claims settled site days, writes anomalies,
// incidents, diagnoses and quality periods with visible_to_owner = false. No email, no AI call.
const BUDGET_MS = 45_000;   // stop claiming before the cron's 60 s http timeout

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: ok } = await supabase.rpc('measurement_intel_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    return json(await runOnce(new SupabaseStore(supabase), { deadlineMs: Date.now() + BUDGET_MS }));
  } catch (e) {
    console.error('measurement-intel run failed', (e as Error)?.message ?? e);
    return json({ error: 'run failed' }, 500);
  }
});
