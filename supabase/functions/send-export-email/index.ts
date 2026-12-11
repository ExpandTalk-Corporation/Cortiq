// Emails the signed-in user a link to an export they uploaded to the private `exports` bucket.
//
// Not a relay: the recipient is always the caller's own account email (from their session; any
// `email` in the body is ignored), and the link is a signed URL this function creates itself for
// an object under the caller's own folder (`<user id>/…`, the bucket's RLS layout). No
// client-supplied URL or HTML reaches the email; every interpolated value is escaped.
import { createClient } from '../_shared/supabase.ts';
import { accessDeniedResponse, requireUserForRequest } from '../_shared/site-access.ts';
import { escapeHtml, sendAlertEmail } from '../_shared/resend.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const LINK_TTL_SECONDS = 3600;
const FORMATS = new Set(['csv', 'json', 'xlsx']);
// <user id>/<report type>/<timestamp>.<ext> — the path ExportButton uploads to.
const PATH_RE = /^([0-9a-f-]{36})\/([A-Za-z0-9_-]{1,64})\/(\d{10,16})\.(csv|json|xlsx)$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const auth = await requireUserForRequest(req);
    if (!auth.ok) return accessDeniedResponse(auth, corsHeaders);
    if (!auth.email) return json({ error: 'Your account has no email address' }, 400);

    const body = await req.json().catch(() => null);
    const path = typeof body?.path === 'string' ? body.path : '';
    const match = PATH_RE.exec(path);
    // The object must sit in the caller's own folder: a user can only mail themselves their own export.
    if (!match || match[1] !== auth.userId) return json({ error: 'Invalid export path' }, 400);
    const format = match[4];
    if (!FORMATS.has(format)) return json({ error: 'Invalid export path' }, 400);
    const reportType = match[2];
    const rowCount = Number.isSafeInteger(body?.rowCount) && body.rowCount >= 0 ? body.rowCount : null;

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const { data: underRate, error: rateErr } = await supabase.rpc('check_rate_limit', {
      p_key: `send-export-email:${auth.userId}`,
      p_max_count: 10,
      p_window_sec: 3600,
    });
    if (!rateErr && underRate === false) return json({ error: 'Too many export emails. Try again later.' }, 429);

    const apiKey = Deno.env.get('RESEND_API_KEY');
    if (!apiKey) return json({ sent: false, reason: 'email_not_configured' });

    // Creating the signed URL also proves the object exists.
    const { data: signed, error: signError } = await supabase.storage
      .from('exports')
      .createSignedUrl(path, LINK_TTL_SECONDS);
    if (signError || !signed?.signedUrl) return json({ error: 'Export not found' }, 404);

    const expiryTime = new Date(Date.now() + LINK_TTL_SECONDS * 1000).toLocaleString('en-US', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
    }) + ' UTC';

    const html = `<!DOCTYPE html>
<html>
  <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
    <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
      <h1 style="font-size: 20px;">Your export is ready</h1>
      <p>Your <strong>${escapeHtml(reportType)}</strong> export is ready for download.</p>
      <ul>
        <li>Format: ${escapeHtml(format.toUpperCase())}</li>
        ${rowCount === null ? '' : `<li>Rows: ${escapeHtml(rowCount.toLocaleString('en-US'))}</li>`}
        <li>Link expires: ${escapeHtml(expiryTime)}</li>
      </ul>
      <p><a href="${escapeHtml(signed.signedUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 24px; text-decoration: none; border-radius: 5px;">Download export</a></p>
      <p style="color: #666; font-size: 13px;">You requested this export in CortIQ. The link works for ${LINK_TTL_SECONDS / 60} minutes.</p>
    </div>
  </body>
</html>`;

    const sent = await sendAlertEmail({
      apiKey,
      to: auth.email,
      subject: 'Your CortIQ export is ready',
      html,
      context: 'send-export-email',
    });
    if (!sent) return json({ sent: false, reason: 'send_failed' }, 502);
    return json({ sent: true });
  } catch (error) {
    console.error('Error sending export email:', error instanceof Error ? error.message : error);
    return json({ error: 'Failed to send export email' }, 500);
  }
});
