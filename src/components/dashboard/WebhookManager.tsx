// Outgoing webhooks for the site. Everything goes through the `webhooks` Edge Function (site owner only):
// the browser never signs or sends a delivery and never sees a stored secret. The secret is shown once,
// on create and rotate.
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Trash2, Send, Plus, Webhook, CheckCircle2, XCircle, RefreshCw, Copy } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import type { Site } from '@/types/dashboard';

interface Endpoint {
  id: string;
  label: string | null;
  url: string;
  is_active: boolean;
  created_at: string;
  has_secret: boolean;
}

interface Delivery {
  id: string;
  channel_id: string;
  event_type: string;
  status: 'pending' | 'success' | 'failed';
  http_status: number | null;
  error: string | null;
  delivered_at: string;
}

interface ListResponse {
  endpoints: Endpoint[];
  deliveries: Delivery[];
  events: Record<string, string>;
}

const ERROR_TEXT: Record<string, string> = {
  invalid_url: 'Invalid URL',
  no_secret: 'No signing secret — rotate it',
  blocked_host: 'Host not allowed',
  https_only: 'https only',
  redirect_not_followed: 'Redirect (not followed)',
  timeout: 'Timed out after 5 s',
  network_error: 'Could not connect',
  http_error: 'Error status',
};

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('webhooks', { body });
  if (error) {
    // supabase-js puts the function's JSON error in error.context
    const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(detail?.error ?? error.message);
  }
  return data as T;
}

export function WebhookManager({ selectedSite }: { selectedSite: Site }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState({ label: '', url: '' });
  const [revealed, setRevealed] = useState<{ id: string; secret: string } | null>(null);
  const key = ['webhooks', selectedSite.id];

  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => call<ListResponse>({ action: 'list', siteId: selectedSite.id }),
    retry: false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const fail = (err: Error) => toast({ title: 'Webhook error', description: err.message, variant: 'destructive' });

  const create = useMutation({
    mutationFn: () => call<{ id: string; secret: string }>({ action: 'create', siteId: selectedSite.id, url: form.url, label: form.label }),
    onSuccess: (r) => { setRevealed(r); setForm({ label: '', url: '' }); refresh(); },
    onError: fail,
  });
  const rotate = useMutation({
    mutationFn: (id: string) => call<{ id: string; secret: string }>({ action: 'rotate', siteId: selectedSite.id, id }),
    onSuccess: (r) => { setRevealed(r); refresh(); },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => call({ action: 'delete', siteId: selectedSite.id, id }),
    onSuccess: () => { toast({ title: 'Webhook removed' }); refresh(); },
    onError: fail,
  });
  const setActive = useMutation({
    mutationFn: (v: { id: string; active: boolean }) => call({ action: 'set_active', siteId: selectedSite.id, ...v }),
    onSuccess: refresh,
    onError: fail,
  });
  const test = useMutation({
    mutationFn: (id: string) => call<{ status: string; httpStatus: number | null; error: string | null }>({ action: 'test', siteId: selectedSite.id, id }),
    onSuccess: (r) => {
      toast(r.status === 'success'
        ? { title: 'Test delivered', description: `HTTP ${r.httpStatus}` }
        : { title: 'Test failed', description: [r.httpStatus && `HTTP ${r.httpStatus}`, r.error && ERROR_TEXT[r.error]].filter(Boolean).join(' · '), variant: 'destructive' });
      refresh();
    },
    onError: fail,
  });

  const endpoints = data?.endpoints ?? [];
  const deliveries = data?.deliveries ?? [];
  const labelOf = (id: string) => endpoints.find(e => e.id === id)?.label || endpoints.find(e => e.id === id)?.url || 'Removed';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Webhook className="h-5 w-5" /> Webhooks</CardTitle>
        <CardDescription>
          CortIQ POSTs a signed JSON event to your URL. Payloads hold no visitor data (no IP, user agent or referrer).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && <p className="text-sm text-muted-foreground">{(error as Error).message}</p>}

        {revealed && (
          <div className="rounded-md border border-primary/40 bg-primary/5 p-4 space-y-2" role="status">
            <p className="text-sm font-medium">Signing secret — shown once. Store it in your receiver now.</p>
            <div className="flex gap-2">
              <Input readOnly value={revealed.secret} className="font-mono text-xs" aria-label="Signing secret" />
              <Button size="sm" variant="outline" aria-label="Copy secret"
                onClick={() => navigator.clipboard?.writeText(revealed.secret).then(() => toast({ title: 'Copied' }))}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setRevealed(null)}>I have stored it</Button>
          </div>
        )}

        <form className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] items-end"
          onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="space-y-1">
            <Label htmlFor="wh-label">Label (optional)</Label>
            <Input id="wh-label" value={form.label} maxLength={100} placeholder="Ops channel"
              onChange={e => setForm(f => ({ ...f, label: e.target.value }))} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wh-url">Endpoint URL</Label>
            <Input id="wh-url" type="url" required value={form.url} maxLength={2048} placeholder="https://example.com/hooks/cortiq"
              onChange={e => setForm(f => ({ ...f, url: e.target.value }))} />
          </div>
          <Button type="submit" disabled={create.isPending || !form.url.startsWith('https://')}>
            <Plus className="h-4 w-4 mr-1" /> Add
          </Button>
        </form>

        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : endpoints.length === 0 ? (
          <p className="text-sm text-muted-foreground">No webhooks yet.</p>
        ) : (
          <ul className="space-y-2">
            {endpoints.map(ep => (
              <li key={ep.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-sm">{ep.label || 'Webhook'}</div>
                  <div className="text-xs text-muted-foreground font-mono break-all">{ep.url}</div>
                  {!ep.has_secret && <Badge variant="destructive" className="mt-1 text-[10px]">No secret — rotate to send</Badge>}
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={ep.is_active} aria-label="Active"
                    onCheckedChange={(v) => setActive.mutate({ id: ep.id, active: v })} />
                  <Button size="sm" variant="outline" onClick={() => test.mutate(ep.id)} disabled={test.isPending || !ep.has_secret}>
                    <Send className="h-4 w-4 mr-1" /> Test
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => rotate.mutate(ep.id)} disabled={rotate.isPending}
                    aria-label="Rotate secret" title="Rotate secret">
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => remove.mutate(ep.id)} disabled={remove.isPending}
                    aria-label="Remove webhook">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {data?.events && (
          <div className="space-y-1">
            <p className="text-sm font-medium">Events</p>
            <ul className="text-xs text-muted-foreground space-y-0.5">
              {Object.entries(data.events).map(([k, v]) => (
                <li key={k}><code className="font-mono">{k}</code> — {v}</li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground pt-1">
              Verify each request: header <code className="font-mono">X-CortIQ-Signature: t=…,v1=…</code> is HMAC-SHA256
              of <code className="font-mono">{'"<t>.<raw body>"'}</code> with your secret. Reject a <code className="font-mono">t</code> older
              than 5 minutes. Redirects are not followed; the timeout is 5 seconds. Deliveries are logged for 30 days.
            </p>
          </div>
        )}

        {deliveries.length > 0 && (
          <div className="space-y-1">
            <p className="text-sm font-medium">Recent deliveries</p>
            <ul className="text-xs space-y-1">
              {deliveries.map(d => (
                <li key={d.id} className="flex flex-wrap items-center gap-2">
                  {d.status === 'success'
                    ? <CheckCircle2 className="h-3.5 w-3.5 text-green-600" aria-label="Delivered" />
                    : <XCircle className="h-3.5 w-3.5 text-destructive" aria-label="Failed" />}
                  <code className="font-mono">{d.event_type}</code>
                  <span className="text-muted-foreground">{labelOf(d.channel_id)}</span>
                  {d.http_status != null && <span>HTTP {d.http_status}</span>}
                  {d.error && <span className="text-muted-foreground">{ERROR_TEXT[d.error] ?? d.error}</span>}
                  <span className="text-muted-foreground ml-auto">{new Date(d.delivered_at).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
