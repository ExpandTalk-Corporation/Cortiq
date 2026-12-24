import { createClient } from '../_shared/supabase.ts';
import { runLinkStep, type Run } from '../_shared/site-quality/run.ts';

// Works one step of a waiting link check. Called every minute by pg_cron, only while a run waits (x-cron-secret;
// verify_jwt is off in config.toml). Owners start a run with the start_link_check() RPC, never here.
Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: ok } = await db.rpc('site_quality_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });

  const { data, error } = await db.rpc('claim_link_check');
  if (error) { console.error('claim_link_check', error); return Response.json({ error: 'claim failed' }, { status: 500 }); }
  const run = (data as Run[] | null)?.[0];
  if (!run) return Response.json({ step: 'idle' });
  try {
    return Response.json({ step: await runLinkStep(db, run) });
  } catch (e) {
    // The lease ends in three minutes and the next step tries again; after 24 hours the run is closed as partial.
    console.error('site-quality step', run.run_id, e instanceof Error ? e.message : 'unknown');
    if (Date.now() - Date.parse(run.created_at) > 24 * 3600_000) {
      await db.rpc('finish_link_check', { p_run_id: run.run_id, p_status: 'partial', p_error: 'Stopped after 24 hours' });
    }
    return Response.json({ error: 'step failed' }, { status: 500 });
  }
});
