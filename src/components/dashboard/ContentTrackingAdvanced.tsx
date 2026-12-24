/**
 * Content tracking: clicks per page element and form results. The tracker stores clicks, not element
 * impressions or hover, so there is no CTR, hover rate or engagement score here.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { useFormStats } from '@/hooks/useFormAnalytics';
import { countElementClicks, type InteractionRow } from '@/lib/elementClicks';
import { readAllRows, rowLimitNote } from '@/lib/readAllRows';
import { LoadError, RowLimitNote } from '@/components/dashboard/LoadError';
import { NotMeasured } from '@/components/dashboard/NotMeasured';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const Loading = () => <p className="py-8 text-center text-muted-foreground">Loading...</p>;

function ElementClicksPanel({ siteId }: { siteId: string }) {
  // The global range as UTC instants (local midnights in the site's zone; end exclusive).
  const { bounds } = useDashboardFilters();
  const [pickedPage, setPickedPage] = useState<string>();

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['element-clicks', siteId, bounds.start, bounds.end],
    enabled: !!siteId,
    queryFn: async () => {
      const { rows, truncated } = await readAllRows<InteractionRow>((from, to) => supabase
        .from('user_interactions')
        .select('id, element_id, element_tag, interaction_type, page_views!inner(url)')
        .eq('page_views.site_id', siteId)
        .gte('page_views.viewed_at', bounds.start)
        .lt('page_views.viewed_at', bounds.end)
        .order('created_at').order('id')
        .range(from, to));
      return { elements: countElementClicks(rows), truncated };
    },
  });

  const elements = data?.elements ?? [];
  const pages = useMemo(() => [...new Set((data?.elements ?? []).map((e) => e.page))], [data]);
  // A page picked on another site or range is not in the list any more.
  const page = pickedPage && pages.includes(pickedPage) ? pickedPage : pages[0];

  if (isLoading) return <Loading />;
  if (error) return <LoadError error={error} onRetry={refetch} what="element clicks" />;
  if (elements.length === 0) {
    return (
      <Card><CardContent className="pt-6">
        <NotMeasured
          label="No element clicks recorded in this period"
          hint="Clicks on links, buttons and menus are recorded by the tracking script after analytics consent."
          tab="setup"
          action="Check the setup"
        />
      </CardContent></Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Element clicks</CardTitle>
            <CardDescription>
              Clicks after analytics consent. How often an element was seen is not measured, so there is no CTR.
            </CardDescription>
          </div>
          <Select value={page} onValueChange={setPickedPage}>
            <SelectTrigger className="w-72" aria-label="Page"><SelectValue /></SelectTrigger>
            <SelectContent>
              {pages.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <RowLimitNote show={data?.truncated} note={rowLimitNote()} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Element</TableHead>
              <TableHead>Type</TableHead>
              <TableHead className="text-right">Clicks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {elements.filter((e) => e.page === page).map((e) => (
              <TableRow key={`${e.element}-${e.tag}`}>
                <TableCell className="font-medium">{e.element}</TableCell>
                <TableCell>{e.tag}</TableCell>
                <TableCell className="text-right">{e.clicks.toLocaleString('en-US')}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function FormsPanel({ siteId }: { siteId: string }) {
  const { data, error, isLoading, refetch } = useFormStats(siteId);
  if (isLoading) return <Loading />;
  if (error) return <LoadError error={error} onRetry={refetch} what="forms" />;
  if (!data?.forms.length) {
    return (
      <Card><CardContent className="pt-6">
        <NotMeasured
          label="No form activity recorded in this period"
          hint="Form starts and submissions are recorded by the tracking script after analytics consent."
          tab="setup"
          action="Check the setup"
        />
      </CardContent></Card>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Forms</CardTitle>
        <CardDescription>Starts and submissions per form. Results per field are not measured.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Form</TableHead>
              <TableHead className="text-right">Starts</TableHead>
              <TableHead className="text-right">Submitted</TableHead>
              <TableHead className="text-right">Abandoned</TableHead>
              <TableHead className="text-right">Completion rate</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.forms.map((f) => (
              <TableRow key={f.form_id}>
                <TableCell className="font-medium">{f.form_name || f.form_id}</TableCell>
                <TableCell className="text-right">{f.starts}</TableCell>
                <TableCell className="text-right">{f.completions}</TableCell>
                <TableCell className="text-right">{f.abandons}</TableCell>
                <TableCell className="text-right">{f.starts > 0 ? `${((f.completions / f.starts) * 100).toFixed(1)}%` : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export function ContentTrackingAdvanced({ siteId }: { siteId: string }) {
  return (
    <Tabs defaultValue="content" className="space-y-4">
      <TabsList>
        <TabsTrigger value="content">Element clicks</TabsTrigger>
        <TabsTrigger value="forms">Forms</TabsTrigger>
      </TabsList>
      <TabsContent value="content"><ElementClicksPanel siteId={siteId} /></TabsContent>
      <TabsContent value="forms"><FormsPanel siteId={siteId} /></TabsContent>
      <p className="text-xs text-muted-foreground">Click and scroll maps per page are under Heatmaps.</p>
    </Tabs>
  );
}
