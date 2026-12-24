import { createClient } from '../_shared/supabase.ts'
import { dayInZone, siteTimeZone } from '../_shared/site-time.ts';
import { aggregateLog } from '../_shared/server-log.ts'
import { jurisdictionGate, runShadow, signalsFrom } from '../_shared/jurisdiction-edge.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const { site_id, log_content, log_format } = await req.json()

    if (!site_id || !log_content || !log_format) {
      return new Response(
        JSON.stringify({ error: 'Missing required fields: site_id, log_content, log_format' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // AuthZ: verify_jwt only proves *someone* is logged in. Confirm the caller owns
    // this site via an RLS-scoped read before the service-role client writes into it
    // (otherwise any account could inject log aggregates into another tenant's site).
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } }
    )
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    const { data: ownedSite } = await userClient
      .from('sites')
      .select('id')
      .eq('id', site_id)
      .maybeSingle()
    if (!ownedSite) {
      return new Response(JSON.stringify({ error: 'Site not found or access denied' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // Validate log format
    if (!['combined', 'json', 'csv'].includes(log_format)) {
      return new Response(
        JSON.stringify({ error: 'Invalid log_format. Must be: combined, json, or csv' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const lines = log_content.split('\n').filter((line: string) => line.trim())

    // Jurisdiction (statistics: bots are skipped, only human page views are aggregated). One decision
    // per import; the log carries no signed geo, so the engine judges by the site's markets.
    // The customer's own Off drops the whole import; opt_in and market rules stay shadow.
    const jurisdiction = jurisdictionGate(supabase, 'import-server-logs', String(site_id), Deno.env.get('JURISDICTION_ENFORCE'))
    const decide = (gpcHeader: boolean, count: number) => jurisdiction.gate(() => ({
      visitor: { country: null, region: null, geoSource: 'adapter' },
      purpose: 'statistics',
      signals: signalsFrom(null, { trackerGate: [], gpcHeader }),
      technique: { storage: 'none', identifiers: 'none' },
    }), count)
    if (await decide(false, lines.length)) {
      return new Response(
        JSON.stringify({
          success: true,
          skipped: 'jurisdiction',
          stats: { total_lines: lines.length, processed_lines: 0, failed_lines: 0 }
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // The same content again: already counted.
    const contentHash = await sha256(log_content)
    const alreadyImported = () => new Response(
      JSON.stringify({ success: true, already_imported: true, stats: { total_lines: lines.length, processed_lines: 0, failed_lines: 0 } }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
    const { data: earlier, error: earlierError } = await supabase.from('server_log_imports')
      .select('id').eq('site_id', site_id).eq('content_hash', contentHash).eq('status', 'completed').maybeSingle()
    if (earlierError) throw new Error('Unable to check earlier imports')
    if (earlier) return alreadyImported()

    // Create import record
    const { data: importRecord, error: importError } = await supabase
      .from('server_log_imports')
      .insert({
        site_id,
        filename: `import_${new Date().toISOString()}`,
        log_format,
        status: 'processing',
        content_hash: contentHash
      })
      .select()
      .single()

    if (importError) {
      console.error('Failed to create import record:', importError)
      return new Response(
        JSON.stringify({ error: 'Failed to create import record' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const fail = async (message: string) => {
      const { error } = await supabase.from('server_log_imports')
        .update({ status: 'failed', error_message: message, completed_at: new Date().toISOString() }).eq('id', importRecord.id)
      if (error) console.error('Failed to mark the import as failed:', error)
    }

    try {
      // Daily rows are keyed by the site's local day of each log line (sites.timezone).
      const siteTz = await siteTimeZone(supabase, String(site_id))
      const { rows, totals } = aggregateLog(log_content, log_format, (at) => dayInZone(at, siteTz))

      // Objected lines are already skipped; their decision is only logged.
      if (totals.objected_lines > 0) runShadow(decide(true, totals.objected_lines))

      if (totals.processed_lines === 0) {
        const message = 'No line could be read. Check that the chosen format matches the file; Combined lines need a time zone, e.g. [10/Jan/2026:13:55:36 +0100].'
        await fail(message)
        return new Response(JSON.stringify({ success: false, error: message, stats: totals }),
          { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }

      // One transaction: either the whole file is counted or nothing is.
      const { error: applyError } = await supabase.rpc('apply_server_log_import', {
        p_import_id: importRecord.id, p_rows: rows,
        p_total: totals.total_lines, p_processed: totals.processed_lines, p_failed: totals.failed_lines,
      })
      if (applyError?.code === '23505') {
        await fail('The same file was imported at the same time')
        return alreadyImported()
      }
      if (applyError) throw new Error(`Database error: ${applyError.message}`)

      return new Response(
        JSON.stringify({ success: true, import_id: importRecord.id, stats: totals }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    } catch (error) {
      await fail((error as Error).message)
      throw error
    }

  } catch (error) {
    console.error('Import server logs error:', error)
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
