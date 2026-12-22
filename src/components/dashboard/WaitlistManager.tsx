// Waitlist: platform admins only (RLS: has_role admin for SELECT/UPDATE; the public form inserts pending rows only).
// Requests are deleted 12 months after they arrived or were last reviewed (waitlist_retention, cron).
import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useIsPlatformAdmin } from '@/hooks/useJurisdictionAdmin';
import { Check, X, Clock, Mail, Building2, Phone, Users } from 'lucide-react';
import { format } from 'date-fns';

interface WaitlistEntry {
  id: string;
  email: string;
  name: string | null;
  company: string | null;
  phone: string | null;
  message: string | null;
  status: string;
  created_at: string;
  reviewed_at: string | null;
  notes: string | null;
}

type Filter = 'all' | 'pending' | 'approved' | 'rejected';

export default function WaitlistManager() {
  const admin = useIsPlatformAdmin();
  const isAdmin = admin.data === true;
  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('pending');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const { toast } = useToast();

  // All rows are loaded once and filtered here, so the counts stay right whatever filter is picked.
  const fetchEntries = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('waitlist')
      .select('id, email, name, company, phone, message, status, created_at, reviewed_at, notes')
      .order('created_at', { ascending: false });
    if (error) {
      toast({ title: 'Error loading waitlist', description: error.message, variant: 'destructive' });
    } else {
      setEntries(data || []);
    }
    setLoading(false);
  }, [toast]);

  useEffect(() => {
    if (isAdmin) fetchEntries();
  }, [isAdmin, fetchEntries]);

  if (!isAdmin) return null;

  const updateStatus = async (id: string, status: 'approved' | 'rejected') => {
    const { data: { user } } = await supabase.auth.getUser();
    const note = notes[id]?.trim();
    const { error } = await supabase
      .from('waitlist')
      .update({
        status,
        reviewed_at: new Date().toISOString(),
        reviewed_by: user?.id ?? null,
        notes: note ? note.slice(0, 2000) : null,
      })
      .eq('id', id);
    if (error) {
      toast({ title: 'Error updating status', description: error.message, variant: 'destructive' });
      return;
    }
    toast({
      title: status === 'approved' ? 'Request approved' : 'Request rejected',
      description: 'No email is sent. Contact the person yourself.',
    });
    fetchEntries();
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'pending':
        return <Badge variant="secondary"><Clock className="h-3 w-3 mr-1" /> Pending</Badge>;
      case 'approved':
        return <Badge variant="default"><Check className="h-3 w-3 mr-1" /> Approved</Badge>;
      case 'rejected':
        return <Badge variant="destructive"><X className="h-3 w-3 mr-1" /> Rejected</Badge>;
      default:
        return <Badge>{status}</Badge>;
    }
  };

  const stats: Record<Filter, number> = {
    all: entries.length,
    pending: entries.filter(e => e.status === 'pending').length,
    approved: entries.filter(e => e.status === 'approved').length,
    rejected: entries.filter(e => e.status === 'rejected').length,
  };
  const shown = filter === 'all' ? entries : entries.filter(e => e.status === filter);
  const tiles: { key: Filter; label: string }[] = [
    { key: 'all', label: 'Total' },
    { key: 'pending', label: 'Pending' },
    { key: 'approved', label: 'Approved' },
    { key: 'rejected', label: 'Rejected' },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="h-5 w-5" />
          Waitlist <Badge variant="outline" className="text-[10px]">Platform admins</Badge>
        </CardTitle>
        <CardDescription>
          Access requests from the pricing page. Requests are deleted 12 months after they arrived or were last reviewed.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
          {tiles.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key)}
              aria-pressed={filter === t.key}
              className={`rounded-lg border p-4 text-center hover:bg-muted/50 ${filter === t.key ? 'ring-2 ring-primary' : ''}`}
            >
              <div className="text-2xl font-bold">{stats[t.key]}</div>
              <div className="text-sm text-muted-foreground">{t.label}</div>
            </button>
          ))}
        </div>

        {loading ? (
          <div className="text-center py-8">Loading...</div>
        ) : shown.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">No requests</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Contact</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Review</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>
                    <div className="space-y-1">
                      <div className="font-medium">{entry.name || '—'}</div>
                      <div className="text-sm text-muted-foreground flex items-center gap-1">
                        <Mail className="h-3 w-3" /> {entry.email}
                      </div>
                      {entry.phone && (
                        <div className="text-sm text-muted-foreground flex items-center gap-1">
                          <Phone className="h-3 w-3" /> {entry.phone}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {entry.company && (
                      <div className="flex items-center gap-1">
                        <Building2 className="h-3 w-3" /> {entry.company}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="max-w-xs">
                    <p className="text-sm whitespace-pre-wrap break-words">{entry.message || '—'}</p>
                  </TableCell>
                  <TableCell>{getStatusBadge(entry.status)}</TableCell>
                  <TableCell className="text-sm">
                    {format(new Date(entry.created_at), 'MMM d, yyyy')}
                  </TableCell>
                  <TableCell className="min-w-[14rem]">
                    {entry.status === 'pending' ? (
                      <div className="space-y-2">
                        <Textarea
                          value={notes[entry.id] ?? ''}
                          onChange={e => setNotes(n => ({ ...n, [entry.id]: e.target.value }))}
                          placeholder="Internal note (optional)"
                          maxLength={2000}
                          rows={2}
                          aria-label={`Note for ${entry.email}`}
                        />
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => updateStatus(entry.id, 'approved')}>
                            <Check className="h-4 w-4 mr-1" /> Approve
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => updateStatus(entry.id, 'rejected')}>
                            <X className="h-4 w-4 mr-1" /> Reject
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="text-sm text-muted-foreground space-y-1">
                        {entry.reviewed_at && <div>{format(new Date(entry.reviewed_at), 'MMM d, yyyy')}</div>}
                        {entry.notes && <p className="whitespace-pre-wrap break-words">{entry.notes}</p>}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
