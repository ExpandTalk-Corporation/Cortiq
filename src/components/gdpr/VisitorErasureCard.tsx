import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { supabase } from '@/integrations/supabase/client';

// Erases one visitor through the erase_visitor RPC (owner-checked, SECURITY DEFINER).
// An email is hashed here (SHA-256 of the trimmed lower-case address, as hubspot-lead-webhook
// stores it), so the address itself never leaves the browser.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value.trim().toLowerCase()));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface ErasureResult {
  total_rows: number;
  rows_deleted: Record<string, number>;
}

interface ErasureLogRow {
  id: string;
  erased_at: string;
  identifier_kinds: string[];
  total_rows: number;
}

const KIND_LABEL: Record<string, string> = { session_id: 'session id', visitor_id: 'visitor id', hashed_email: 'email' };

export function VisitorErasureCard({ siteId }: { siteId: string }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [sessions, setSessions] = useState('');
  const [visitorId, setVisitorId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ErasureResult | null>(null);

  const log = useQuery({
    queryKey: ['visitor-erasures', siteId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from('visitor_erasures')
        .select('id, erased_at, identifier_kinds, total_rows')
        .eq('site_id', siteId)
        .order('erased_at', { ascending: false })
        .limit(5);
      if (error) throw error;
      return (data ?? []) as ErasureLogRow[];
    },
  });

  const sessionIds = sessions.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const emailValid = email.trim() === '' || /^[^\s@]+@[^\s@]+$/.test(email.trim());
  const visitorValid = visitorId.trim() === '' || UUID_RE.test(visitorId.trim());
  const hasInput = sessionIds.length > 0 || email.trim() !== '' || visitorId.trim() !== '';
  const canSubmit = hasInput && emailValid && visitorValid && sessionIds.length <= 50 && !running;

  const erase = async () => {
    setRunning(true);
    try {
      const hashedEmail = email.trim() ? await sha256Hex(email) : null;
      const { data, error } = await (supabase as any).rpc('erase_visitor', {
        p_site_id: siteId,
        p_session_ids: sessionIds.length ? sessionIds : null,
        p_visitor_id: visitorId.trim() || null,
        p_hashed_email: hashedEmail,
      });
      if (error) throw error;
      setResult(data as ErasureResult);
      setEmail('');
      setSessions('');
      setVisitorId('');
      toast.success(`Erased ${(data as ErasureResult).total_rows} rows`);
      queryClient.invalidateQueries({ queryKey: ['visitor-erasures', siteId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erasure failed');
    } finally {
      setRunning(false);
      setConfirmOpen(false);
    }
  };

  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div>
        <h3 className="flex items-center gap-2 font-medium">
          <Trash2 className="h-4 w-4" />
          Erase a visitor
        </h3>
        <p className="text-sm text-muted-foreground">
          Deletes every row CortIQ holds for one visitor on this site: sessions, page views, events, consents,
          recordings, form data, conversions and click IDs. Give any identifier you have; sessions linked to it are
          found automatically. This cannot be undone.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="erase-email">Email (for conversions from your CRM)</Label>
          <Input id="erase-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com" autoComplete="off" />
          <p className="text-xs text-muted-foreground">Hashed in your browser; the address is never sent.</p>
          {!emailValid && <p className="text-xs text-destructive">Not a valid email address.</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="erase-visitor">Visitor id</Label>
          <Input id="erase-visitor" value={visitorId} onChange={(e) => setVisitorId(e.target.value)}
            placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" />
          {!visitorValid && <p className="text-xs text-destructive">A visitor id is a UUID.</p>}
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="erase-sessions">Session ids</Label>
        <Textarea id="erase-sessions" value={sessions} onChange={(e) => setSessions(e.target.value)} rows={2}
          placeholder="One per line or comma separated (the visitor finds theirs under cortiq_session_id in the browser's session storage)" />
        {sessionIds.length > 50 && <p className="text-xs text-destructive">At most 50 session ids at a time.</p>}
      </div>

      <Button variant="destructive" disabled={!canSubmit} onClick={() => setConfirmOpen(true)}>
        Erase visitor data
      </Button>

      {result && (
        <div className="rounded-md bg-muted p-3 text-sm">
          <p className="font-medium">{result.total_rows === 0 ? 'No data found for this visitor.' : `${result.total_rows} rows erased.`}</p>
          {result.total_rows > 0 && (
            <ul className="mt-1 text-xs text-muted-foreground">
              {Object.entries(result.rows_deleted).map(([table, n]) => <li key={table}>{table}: {n}</li>)}
            </ul>
          )}
        </div>
      )}

      {(log.data?.length ?? 0) > 0 && (
        <div className="text-xs text-muted-foreground">
          <p className="font-medium">Recent erasures (counts only, no identifiers are kept)</p>
          <ul>
            {log.data!.map((row) => (
              <li key={row.id}>
                {new Date(row.erased_at).toLocaleString()} · by {row.identifier_kinds.map((k) => KIND_LABEL[k] ?? k).join(', ')} · {row.total_rows} rows
              </li>
            ))}
          </ul>
        </div>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !running && setConfirmOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Erase this visitor's data?</AlertDialogTitle>
            <AlertDialogDescription>
              Every row linked to the identifiers you gave is deleted permanently from this site's data. Aggregate
              daily counts are not changed. The erasure is logged with row counts only.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={running}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={running}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => { e.preventDefault(); void erase(); }}>
              {running ? 'Erasing…' : 'Erase permanently'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
