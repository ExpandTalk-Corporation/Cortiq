// Settings → Site quality: links on the customer's own site that do not work. Spec 2026-12-24-site-quality-checks-design.md.
// Copy rule: say what was tested and what was found. No score, no verdict on the site, and "could not check" is never
// called broken.
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LoadError } from '@/components/dashboard/LoadError';
import { isActive, useLinkCheck } from '@/hooks/useLinkCheck';
import { useToast } from '@/hooks/use-toast';
import { downloadCsv, toCsv } from '@/lib/csv';
import { loadErrorText } from '@/lib/loadError';
import { normalizeTimeZone } from '@/lib/siteTime';
import type { Site } from '@/types/dashboard';

const STATES: Record<string, { label: string; variant: 'destructive' | 'secondary' | 'outline' }> = {
  broken: { label: 'Broken', variant: 'destructive' },
  server_error: { label: 'Server error', variant: 'destructive' },
  redirect_chain: { label: 'Several redirects', variant: 'secondary' },
  insecure: { label: 'http link', variant: 'secondary' },
  unclear: { label: 'Could not check', variant: 'outline' },
};
const SHOWN = 50;

export function SiteQualityTab({ selectedSite }: { selectedSite: Site }) {
  const { runs, findings, start } = useLinkCheck(selectedSite.id);
  const { toast } = useToast();
  const [all, setAll] = useState(false);
  const timeZone = normalizeTimeZone(selectedSite.timezone);
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone, dateStyle: 'medium', timeStyle: 'short' });

  const active = runs.data?.find((r) => isActive(r.status));
  const last = runs.data?.find((r) => !isActive(r.status));
  const rows = findings.data ?? [];
  const total = rows[0]?.total ?? 0;

  const begin = () => start.mutate(undefined, {
    onSuccess: () => toast({ title: 'Link check started', description: 'You can leave this page. The result appears here when the check is done.' }),
    onError: (e) => toast({ title: 'The link check did not start', description: loadErrorText(e), variant: 'destructive' }),
  });
  const exportCsv = () => downloadCsv(`link-check-${last?.finished_at?.slice(0, 10) ?? 'result'}`, toCsv(
    ['Status', 'Link', 'Reason', 'HTTP status', 'Link text', 'Pages with the link', 'Number of pages', 'Page views, 28 days', 'First seen', 'Last seen'],
    rows.map((r) => [STATES[r.state]?.label ?? r.state, r.target, r.reason, r.http_status, r.link_text, r.pages.join(' '), r.page_count, r.views ?? 'Not measured', r.first_seen_at, r.last_seen_at])));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="max-w-2xl space-y-1.5">
          <CardTitle>Links that do not work</CardTitle>
          <CardDescription>
            CortIQ opens up to 200 pages of {selectedSite.domain}, from your sitemap and your most viewed pages, and tests up to 2,000
            addresses they link to. It sends at most one request per second to each server and follows robots.txt, so a check can take
            from a few minutes to over an hour.
          </CardDescription>
        </div>
        <div className="flex gap-2">
          {rows.length > 0 && <Button variant="outline" onClick={exportCsv}>Export CSV</Button>}
          <Button onClick={begin} disabled={runs.isLoading || !!active || start.isPending}>{active ? 'Checking…' : 'Check links'}</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {runs.error && <LoadError error={runs.error} onRetry={runs.refetch} what="link checks" />}
        {findings.error && <LoadError error={findings.error} onRetry={findings.refetch} what="links" />}

        {active && (
          <p role="status" className="text-sm">
            Check in progress, started {when(active.created_at)}.{' '}
            {active.pages_planned ? `${active.pages_planned} pages to read.` : 'Finding the pages to read.'} Links that look broken are
            tried again after ten minutes before they are reported.
          </p>
        )}
        {last && <RunSummary run={last} when={when} />}
        {runs.data && !last && !active && (
          <p className="text-sm text-muted-foreground">Not checked yet. Start a check to see which links fail and on which pages they are.</p>
        )}

        {last && findings.data && rows.length === 0 && last.status === 'done' && (last.links_tested ?? 0) > 0 && (
          <p className="text-sm">No problems found in the links that were tested.</p>
        )}
        {rows.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead>Link</TableHead>
                  <TableHead>On pages</TableHead>
                  <TableHead className="text-right">Page views, 28 days</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(all ? rows : rows.slice(0, SHOWN)).map((r) => (
                  <TableRow key={`${r.state} ${r.target}`} className="align-top">
                    <TableCell className="space-y-1">
                      <Badge variant={STATES[r.state]?.variant ?? 'outline'} className="whitespace-nowrap">{STATES[r.state]?.label ?? r.state}</Badge>
                      <p className="text-xs text-muted-foreground">{r.reason}{r.http_status ? ` (${r.http_status})` : ''}</p>
                    </TableCell>
                    <TableCell className="max-w-md">
                      <a href={r.target} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline underline-offset-2">{r.target}</a>
                      {r.link_text && <p className="text-xs text-muted-foreground">Link text: {r.link_text}</p>}
                      <p className="text-xs text-muted-foreground">First seen {when(r.first_seen_at)}</p>
                    </TableCell>
                    <TableCell className="max-w-xs text-sm">
                      <ul>{r.pages.slice(0, 5).map((p) => <li key={p} className="break-all">{p === '/sitemap.xml' ? 'Listed in the sitemap' : p}</li>)}</ul>
                      {r.page_count > 5 && <p className="text-xs text-muted-foreground">and {r.page_count - 5} more</p>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.views ?? <span className="text-xs text-muted-foreground">Not measured</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length > SHOWN && !all && <Button variant="outline" size="sm" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
            {total > rows.length && <p role="note" className="text-xs text-muted-foreground">Showing the first {rows.length} of {total} links.</p>}
          </>
        )}
        <p className="text-xs text-muted-foreground">
          Links that JavaScript adds after the page has loaded are not included. "Could not check" means that the other site refused or did
          not answer; the link may work for visitors. Page views are for the pages that hold the link.
        </p>
      </CardContent>
    </Card>
  );
}

type Run = NonNullable<ReturnType<typeof useLinkCheck>['runs']['data']>[number];

function RunSummary({ run, when }: { run: Run; when: (iso: string) => string }) {
  const at = when(run.finished_at ?? run.created_at);
  if (run.status === 'failed') return <p className="text-sm text-destructive">The check on {at} failed: {run.error}. Earlier results are kept.</p>;
  const missedPages = (run.pages_found ?? 0) - (run.pages_tested ?? 0);
  const missedLinks = (run.links_found ?? 0) - (run.links_tested ?? 0);
  return (
    <div className="text-sm">
      <p>
        Last check {at}: {run.pages_tested} of {run.pages_found} known pages read, {run.links_tested} of {run.links_found} addresses tested.
        {run.status === 'partial' && ' The check stopped before it was done, so earlier results are kept.'}
      </p>
      {(missedPages > 0 || missedLinks > 0) && (
        <p className="text-xs text-muted-foreground">
          The rest were over the limit, blocked by robots.txt, or did not open as a page. They are not counted as working.
        </p>
      )}
    </div>
  );
}
