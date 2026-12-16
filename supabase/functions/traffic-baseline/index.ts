import { createClient } from '../_shared/supabase.ts';
import { addDays, siteTimeZone, todayInZone } from '../_shared/site-time.ts';
import { runBaseline, type BaselineRow } from '../_shared/traffic-baseline/model.ts';
import { buildDays, calmDays, toDbRow, type InputRow, type SupportRow } from '../_shared/traffic-baseline/inputs.ts';

// Nightly from pg_cron (x-cron-secret, checked against a vault secret; verify_jwt is off in config.toml).
// Shadow mode, spec 2026-12-07: for each pilot site (traffic_baseline_pilot_sites) rolls up the session shape, runs the
// adaptive baseline over the last WINDOW_DAYS per stream and upserts traffic_baseline_daily. Nothing here changes a
// number a customer sees. The sessions stream runs first so its calm days can support the aggregate stream.

const WINDOW_DAYS = 180;
const CHUNK = 500;

type Client = ReturnType<typeof createClient>;

async function rpc<T>(supabase: Client, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function runSite(supabase: Client, siteId: string, from: string, to: string, computedAt: string) {
  await rpc(supabase, 'rollup_sessions_shape_range', { p_site_id: siteId, p_from: from, p_to: to });
  const support = (await rpc<SupportRow[] | null>(supabase, 'traffic_baseline_support', { p_site_id: siteId, p_from: from, p_to: to })) ?? [];

  const written: Record<string, number> = {};
  let sessionsRows: BaselineRow[] = [];
  for (const stream of ['sessions', 'aggregate'] as const) {
    const inputs = (await rpc<InputRow[] | null>(supabase, 'traffic_baseline_inputs', { p_site_id: siteId, p_stream: stream, p_from: from, p_to: to })) ?? [];
    const days = buildDays(inputs, to, support, stream === 'aggregate' ? calmDays(sessionsRows) : undefined);
    const rows = runBaseline(days);
    if (stream === 'sessions') sessionsRows = rows;
    const dbRows = rows.map((r) => toDbRow(siteId, stream, r, computedAt));
    for (let i = 0; i < dbRows.length; i += CHUNK) {
      const { error } = await supabase.from('traffic_baseline_daily')
        .upsert(dbRows.slice(i, i + CHUNK), { onConflict: 'site_id,day,stream,segment,method_version' });
      if (error) throw new Error(`traffic_baseline_daily: ${error.message}`);
    }
    written[stream] = dbRows.length;
  }
  return written;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: ok } = await supabase.rpc('site_uptime_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });

  const { data: pilots, error } = await supabase.from('traffic_baseline_pilot_sites').select('site_id');
  if (error) {
    console.error('traffic-baseline pilots', error);
    return Response.json({ error: 'pilots failed' }, { status: 500 });
  }

  const computedAt = new Date().toISOString();

  const results = [];
  for (const { site_id } of pilots ?? []) {
    try {
      // Site days: the window ends with the site's local yesterday (aggregate rollups use local days).
      const today = todayInZone(await siteTimeZone(supabase, site_id));
      const to = addDays(today, -1);
      const from = addDays(today, -WINDOW_DAYS);
      results.push({ ok: true, rows: await runSite(supabase, site_id, from, to, computedAt) });
    } catch (e) {
      // One failing site never stops the others; the id stays in the function log only.
      console.error('traffic-baseline site', site_id, e);
      results.push({ ok: false });
    }
  }
  return Response.json({ sites: results.length, failed: results.filter((r) => !r.ok).length });
});
