import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { isOnSite, siteHomeUrl } from '@/lib/siteUrl';
import { GSCAIPerformanceSection } from '@/components/dashboard/GSCAIPerformanceSection';
import { buildFixBrief } from '../../../../supabase/functions/_shared/geo/fix-brief.ts';
import { auditScopeLine, LIGHTHOUSE_WIDTHS, lighthouseCommands } from '../../../../supabase/functions/_shared/geo/site-checks.ts';
import { MIN_PASSAGE_WORDS, type PassageSignals } from '../../../../supabase/functions/_shared/geo/citability.ts';
import { signalLine } from '../../../../supabase/functions/_shared/geo/fix-brief.ts';
// site-report.ts has no imports; site-sample.ts would pull the fetch code into the bundle.
import {
  isSiteScope, NOT_AUDITED_LABEL, SOURCE_LABEL, siteScopeLine, type AuditScope,
} from '../../../../supabase/functions/_shared/geo/site-report.ts';
import {
  compareAudits, formatDiff, overallChangeByUrl, previousAudit, type AuditRow,
} from '../../../../supabase/functions/_shared/geo/audit-delta.ts';
import { ROBOTS_TXT_ONLY_TOKENS } from '@/lib/aiBotRegistry';
import { KEY_CRAWLERS } from '../../../../supabase/functions/_shared/geo/site-checks.ts';
import type { UaProbe, ProbeReason } from '../../../../supabase/functions/_shared/geo/ua-probe.ts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Separator } from '@/components/ui/separator';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import {
  RefreshCw, Globe, FileText, Code2, Bot, AlertTriangle,
  CheckCircle2, XCircle, Clock, ChevronDown, ChevronUp, Sparkles, CalendarClock, ExternalLink, Quote,
  ClipboardCopy, Download,
} from 'lucide-react';

interface PassageScore {
  heading: string;
  wordCount: number;
  total: number;
  grade: string;
  preview: string;
  signals?: PassageSignals;
}

interface GeoAudit {
  id: string;
  url: string;
  overall_score: number;
  content_score: number;
  technical_score: number;
  schema_score: number;
  crawler_score: number;
  freshness_score: number;
  page_last_modified: string | null;
  findings: Record<string, unknown>;
  recommendations: Array<{
    key?: string; priority: string; category: string; issue: string; fix: string; section?: string; urls?: string[];
  }>;
  schema_types: string[];
  crawler_access: Record<string, string>;
  has_llms_txt: boolean;
  citability_analysis: string | null;
  // Score model v2 (geo-analyze SCORE_VERSION); null/1 on older audits.
  citability_score: number | null;
  // language/reliable from score v3; absent on older audits (English patterns).
  citability_details: {
    passages: number; optimalLengthPassages: number; top: PassageScore[]; bottom: PassageScore[];
    language?: 'en' | 'sv' | 'other'; reliable?: boolean;
  } | null;
  score_version: number;
  audit_duration_ms: number;
  created_at: string;
}

// Site-mode fields of geo_audits.findings (2026-12); absent on single-URL audits.
interface SiteSection {
  section: string; urlCount: number; sampled: string[]; audited: number; thin: number; stubs: number;
  template: boolean; templateSimilarity: number | null; estimatedThin: number | null;
}
interface SiteRedirect {
  requested: string; finalUrl: string | null; status: number | null; dropsPath: boolean;
  hops: Array<{ url: string; status: number }>;
}
interface SiteFindings {
  scope?: { mode?: string };
  sections?: SiteSection[];
  redirects?: SiteRedirect[];
  siteSummary?: string[];
}

interface PageSummary {
  url: string;
  overall_score: number;
  freshness_score: number;
  page_last_modified: string | null;
  created_at: string;
  score_version: number | null;
  /** findings.scope.mode: 'site' on site-mode audits. */
  mode?: string | null;
}

// Typed as string: the JSON path alias otherwise sends the select-string type parser past its depth limit (TS2589).
const PAGE_ROW_COLUMNS: string =
  'url, overall_score, freshness_score, page_last_modified, created_at, score_version, mode:findings->scope->>mode';

const toPageSummary = (a: GeoAudit): PageSummary => ({
  url: a.url, overall_score: a.overall_score, freshness_score: a.freshness_score, page_last_modified: a.page_last_modified,
  created_at: a.created_at, score_version: a.score_version, mode: (a.findings?.scope as { mode?: string } | undefined)?.mode ?? null,
});

function SinceLastAuditCard({ audit, history }: { audit: GeoAudit; history: GeoAudit[] }) {
  const prev = previousAudit(history, audit);
  if (prev.status === 'none') return null;
  const when = new Date(prev.previous.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  if (prev.status === 'other_version') {
    return (
      <p className="text-xs text-muted-foreground">
        Previous audit of this URL ({when}) used score model v{prev.previous.score_version ?? 1}: not compared with this one (v{audit.score_version}).
      </p>
    );
  }
  const delta = compareAudits(prev.previous, audit);
  const recLine = (r: { priority: string; issue: string; section?: string }, i: number) => (
    <li key={i} className="flex items-start gap-2 text-xs">
      <Badge variant="outline" className={`text-[10px] shrink-0 ${PRIORITY_BADGE[r.priority] ?? ''}`}>{r.priority}</Badge>
      <span>{r.issue}</span>
    </li>
  );
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Clock className="h-4 w-4" /> Changed since the previous audit
        </CardTitle>
        <CardDescription>
          Compared with the audit of {when} (same URL, same score model v{audit.score_version}). A score change is a change in
          what this audit measures, not a measured change in AI traffic or citations.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {delta.scores.map((c) => (
            <Badge key={c.label} variant="outline" className="text-xs font-normal">
              {c.label} {c.before} → {c.after}{' '}
              <span className={`ml-1 font-semibold ${c.diff > 0 ? 'text-green-400' : c.diff < 0 ? 'text-red-400' : 'text-muted-foreground'}`}>{formatDiff(c.diff)}</span>
            </Badge>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <p className="text-sm font-medium mb-2 flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-green-400" /> No longer reported ({delta.resolved.length})</p>
            {delta.resolved.length ? <ul className="space-y-1.5">{delta.resolved.map(recLine)}</ul> : <p className="text-xs text-muted-foreground">None.</p>}
          </div>
          <div>
            <p className="text-sm font-medium mb-2 flex items-center gap-1.5"><AlertTriangle className="h-4 w-4 text-yellow-400" /> New in this audit ({delta.added.length})</p>
            {delta.added.length ? <ul className="space-y-1.5">{delta.added.map(recLine)}</ul> : <p className="text-xs text-muted-foreground">None.</p>}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{delta.stillOpen} {delta.stillOpen === 1 ? 'item is' : 'items are'} in both audits.</p>
      </CardContent>
    </Card>
  );
}

interface AIVisibilityTabProps {
  siteId: string;
  /** The selected site's domain: the default audit URL, and which audits are shown first. */
  siteDomain: string;
  onNavigateToIntegrations?: () => void;
}

const SCORE_COLOR = (score: number) =>
  score >= 75 ? 'text-green-400' : score >= 50 ? 'text-yellow-400' : 'text-red-400';

// Full class names so Tailwind generates them (a runtime `[&>div]:${…}` never matched).
const SCORE_BAR = (score: number) =>
  score >= 75 ? '[&>div]:bg-green-500' : score >= 50 ? '[&>div]:bg-yellow-500' : '[&>div]:bg-red-500';

const PRIORITY_BADGE: Record<string, string> = {
  high:   'bg-red-500/20 text-red-400 border-red-500/30',
  medium: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
  low:    'bg-blue-500/20 text-blue-400 border-blue-500/30',
};

const CRAWLER_ICON = (status: string) =>
  status === 'allowed'
    ? <CheckCircle2 className="h-4 w-4 text-green-400" />
    : status === 'blocked'
    ? <XCircle className="h-4 w-4 text-red-400" />
    : <Clock className="h-4 w-4 text-muted-foreground" />;

// HTTP answers per bot from the server paths (get_ai_bot_observed_status, last 30 days).
interface ObservedStatus {
  bot_name: string; with_status: number; s2xx: number; s3xx: number; s4xx: number; s429: number; s5xx: number;
  without_status: number; last_seen: string;
}
type ObservedStatusRpc = {
  rpc(fn: 'get_ai_bot_observed_status', args: { p_site_id: string; p_days: number }): Promise<{ data: ObservedStatus[] | null; error: unknown }>;
};

const PROBE_REASON: Record<ProbeReason, string> = {
  loaded: 'Page loaded',
  refused: 'Refused while the normal fetch loaded',
  block_page: 'CDN block page',
  challenge: 'Bot challenge',
  auth_or_rate_limit: 'Login or rate limit',
  server_error: 'Server error',
  no_answer: 'No answer',
  baseline_failed: 'Normal fetch failed too',
};

const PROBE_STATUS_CLASS: Record<string, string> = {
  allowed: 'text-green-400', blocked: 'text-red-400', inconclusive: 'text-muted-foreground',
};

function observedSummary(o: ObservedStatus | undefined): string {
  if (!o || Number(o.with_status) === 0) return 'No server data';
  const parts = [
    ['2xx', o.s2xx], ['3xx', o.s3xx], ['4xx', o.s4xx], ['429', o.s429], ['5xx', o.s5xx],
  ].filter(([, n]) => Number(n) > 0).map(([k, n]) => `${k} ×${n}`);
  return parts.join(' · ');
}

// robots.txt-only tokens (Google-Extended): a rule for that name, never a crawler that visits.
const ROBOTS_TOKEN = new Set(Object.keys(ROBOTS_TXT_ONLY_TOKENS));

const LANGUAGE_NAME: Record<string, string> = { en: 'English', sv: 'Swedish' };

function citabilityLanguageNote(d: GeoAudit['citability_details'], scoreVersion: number): string {
  if (!d?.language || scoreVersion < 3) return 'Scored with English patterns (older audit: re-run for a language-aware score).';
  if (d.language === 'other' || d.reliable === false) {
    return 'The page language is neither English nor Swedish: passages are shown as a rough guide only, and the GEO score leaves citability out.';
  }
  return `Scored with ${LANGUAGE_NAME[d.language]} patterns.`;
}

// The page language the audit used, for the label above the scores.
function pageLanguageLabel(d: GeoAudit['citability_details'], scoreVersion: number): string {
  if (!d?.language || scoreVersion < 3) return 'Page language: not detected (older audit)';
  if (d.language === 'other') return 'Page language: not English or Swedish';
  return `Page language: ${LANGUAGE_NAME[d.language]}`;
}

const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };

function briefFileName(url: string): string {
  const slug = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `ai-visibility-fix-brief-${slug || 'page'}.md`;
}

/** Site audit: sampled sections, the audited URL list and redirect checks. Site score = home page score. */
function SiteAuditCard({ scope, findings }: { scope: AuditScope; findings: SiteFindings }) {
  const sections = findings.sections ?? [];
  const redirects = findings.redirects ?? [];
  const summary = findings.siteSummary ?? [];
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Globe className="h-4 w-4" /> Site audit
        </CardTitle>
        <CardDescription>
          {scope.audited.length} pages sampled from: {SOURCE_LABEL[scope.source]}. The scores above are the home page's;
          section figures cover the sampled pages, and counts for the rest of a section are an estimate.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {summary.length > 0 && (
          <ul className="text-sm space-y-1 list-disc pl-5">
            {summary.map(s => <li key={s}>{s}</li>)}
          </ul>
        )}

        {sections.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b">
                  <th className="py-2 pr-3 font-medium">Section</th>
                  <th className="py-2 pr-3 font-medium text-right">URLs found</th>
                  <th className="py-2 pr-3 font-medium text-right">Audited</th>
                  <th className="py-2 pr-3 font-medium text-right">Thin</th>
                  <th className="py-2 pr-3 font-medium text-right">Thin in section (estimate)</th>
                  <th className="py-2 pr-3 font-medium">Template text</th>
                  <th className="py-2 font-medium text-right">Stubs</th>
                </tr>
              </thead>
              <tbody>
                {sections.map(s => (
                  <tr key={s.section} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-mono text-xs">{s.section}</td>
                    <td className="py-2 pr-3 text-right">{s.urlCount}</td>
                    <td className="py-2 pr-3 text-right">{s.audited}</td>
                    <td className="py-2 pr-3 text-right">{s.thin}</td>
                    <td className="py-2 pr-3 text-right">{s.estimatedThin != null ? `~${s.estimatedThin}` : '—'}</td>
                    <td className="py-2 pr-3">
                      {s.template
                        ? <Badge variant="outline" className="text-xs">Similar ({Math.round((s.templateSimilarity ?? 0) * 100)} %)</Badge>
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="py-2 text-right">{s.stubs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {redirects.some(r => r.dropsPath) && (
          <div className="space-y-1">
            <p className="text-sm font-medium">Redirects that drop the path</p>
            <ul className="space-y-0.5">
              {redirects.filter(r => r.dropsPath).map(r => (
                <li key={r.requested} className="font-mono text-xs break-all">
                  {r.requested} → {r.finalUrl ?? 'no answer'}
                </li>
              ))}
            </ul>
          </div>
        )}

        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Audited URLs ({scope.audited.length}){scope.notAudited.length > 0 && `, ${scope.notAudited.length} not audited`}
          </summary>
          <ul className="mt-2 space-y-0.5">
            {scope.audited.map(u => <li key={u} className="font-mono text-xs break-all">{u}</li>)}
            {scope.notAudited.map(n => (
              <li key={n.url} className="font-mono text-xs break-all text-muted-foreground">
                {n.url} <span className="font-sans">— {NOT_AUDITED_LABEL[n.reason]}{n.status ? ` ${n.status}` : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      </CardContent>
    </Card>
  );
}

/** The scores of the audit on screen, first on the page. Every card has the same rows, so names, numbers and bars line up. */
function ScoreOverview({ audit }: { audit: GeoAudit }) {
  const details = audit.citability_details;
  const unscored = details?.reliable === false;
  const language = details?.language && details.language !== 'other' ? ` · ${LANGUAGE_NAME[details.language]}` : '';
  const cards: Array<{ label: string; score: number | null; icon: typeof Quote; desc: string }> = [
    { label: 'GEO score', score: audit.overall_score, icon: Sparkles, desc: 'Overall, out of 100' },
    ...(audit.citability_score != null
      ? [{
          label: 'Citability', score: unscored ? null : audit.citability_score, icon: Quote,
          desc: unscored ? 'Not scored: language not supported' : `${details?.passages ?? 0} passages${language}`,
        }]
      : []),
    { label: 'Content', score: audit.content_score, icon: FileText, desc: 'Headings, word count, structure' },
    { label: 'Technical', score: audit.technical_score, icon: Code2, desc: audit.score_version >= 2 ? 'Meta, HTML rendering, security headers' : 'Meta, canonical, HTTPS' },
    { label: 'Schema', score: audit.schema_score, icon: Globe, desc: 'JSON-LD structured data' },
    { label: 'AI access', score: audit.crawler_score, icon: Bot, desc: audit.score_version >= 2 ? 'AI search crawlers and llms.txt' : 'Robots.txt AI access' },
    { label: 'Freshness', score: audit.freshness_score, icon: CalendarClock, desc: audit.page_last_modified ? `Updated ${new Date(audit.page_last_modified).toLocaleDateString('en-GB')}` : 'No date signal found' },
  ];
  return (
    <section aria-label="Audit scores" className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Scores for <span className="font-mono text-foreground break-all">{audit.url.replace(/^https?:\/\//, '')}</span>
        {' · '}audited {new Date(audit.created_at).toLocaleDateString('en-GB')}
      </p>
      <div className={`grid grid-cols-2 gap-3 sm:grid-cols-4 ${cards.length === 7 ? '2xl:grid-cols-7' : '2xl:grid-cols-6'}`}>
        {cards.map(({ label, score, icon: Icon, desc }, i) => (
          <Card key={label} className={i === 0 ? 'col-span-2 border-primary/40 bg-primary/5 2xl:col-span-1' : ''}>
            <CardContent className="p-4">
              <div className="flex h-5 items-center gap-1.5 whitespace-nowrap text-sm font-medium">
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" /> {label}
              </div>
              <div className={`mt-2 text-4xl font-bold leading-none tabular-nums ${score == null ? 'text-muted-foreground' : SCORE_COLOR(score)}`}>
                {score ?? '—'}
              </div>
              <Progress value={score ?? 0} aria-label={label} className={`mt-3 h-1.5 ${SCORE_BAR(score ?? 0)}`} />
              <p className="mt-2 text-xs text-muted-foreground">{desc}</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

export function AIVisibilityTab({ siteId, siteDomain, onNavigateToIntegrations }: AIVisibilityTabProps) {
  const defaultUrl = siteHomeUrl(siteDomain);

  const [audit, setAudit] = useState<GeoAudit | null>(null);
  const [pages, setPages] = useState<PageSummary[]>([]);
  // Recent full audits (comparison with the previous run) and every audit's summary row (the Change column).
  const [history, setHistory] = useState<GeoAudit[]>([]);
  const [allRows, setAllRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [auditUrl, setAuditUrl] = useState(defaultUrl);
  const [observed, setObserved] = useState<ObservedStatus[]>([]);

  // The URL field follows the site picker.
  useEffect(() => { setAuditUrl(defaultUrl); }, [defaultUrl]);

  const fetchLatest = useCallback(async () => {
    setLoading(true);
    const [{ data: recentAudits }, { data: allAudits }] = await Promise.all([
      supabase
        .from('geo_audits')
        .select('*')
        .eq('site_id', siteId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('geo_audits')
        .select(PAGE_ROW_COLUMNS)
        .eq('site_id', siteId)
        .order('created_at', { ascending: false }),
    ]);
    // Audits of other domains (competitor checks) are kept, but the site's own page is shown first.
    const recent = (recentAudits ?? []) as unknown as GeoAudit[];
    setHistory(recent);
    const rows = (allAudits ?? []) as unknown as PageSummary[];
    setAllRows(rows);
    setAudit(recent.find((a) => isOnSite(a.url, siteDomain)) ?? recent[0] ?? null);
    // Deduplicate: keep latest audit per URL
    const seen = new Set<string>();
    const deduped: PageSummary[] = [];
    for (const row of rows) {
      if (!seen.has(row.url)) {
        seen.add(row.url);
        deduped.push(row);
      }
    }
    setPages(deduped);
    setLoading(false);
  }, [siteId, siteDomain]);

  useEffect(() => { fetchLatest(); }, [fetchLatest]);

  useEffect(() => {
    let cancelled = false;
    setObserved([]);
    (supabase as unknown as ObservedStatusRpc).rpc('get_ai_bot_observed_status', { p_site_id: siteId, p_days: 30 })
      .then(({ data }) => { if (!cancelled) setObserved(data ?? []); });
    return () => { cancelled = true; };
  }, [siteId]);
  const hasObserved = observed.some((o) => Number(o.with_status) > 0);
  const uaProbe = audit?.findings.uaProbe as UaProbe | undefined;
  const probeOnSite = !!audit && isOnSite(audit.url, siteDomain);

  async function runAudit() {
    const url = auditUrl.trim();
    if (!url) { toast.error('Enter the URL to analyze.'); return; }
    const normalized = `https://${url.replace(/^https?:\/\//i, '')}`;
    setRunning(true);
    try {
      const { data, error } = await supabase.functions.invoke('geo-analyze', {
        body: { siteId, url: normalized },
      });
      if (error || !data?.success) {
        let msg = data?.error ?? error?.message ?? 'Audit failed';
        try {
          const body = await (error as any)?.context?.json?.();
          if (body?.error) msg = body.error;
        } catch { /* ignore */ }
        throw new Error(msg);
      }
      setAudit(data.audit);
      setHistory(prev => [data.audit, ...prev]);
      setAllRows(prev => [toPageSummary(data.audit), ...prev]);
      // Refresh pages list with new entry
      setPages(prev => [toPageSummary(data.audit), ...prev.filter(p => p.url !== data.audit.url)]);
      toast.success('AI Visibility audit complete');
      // The audit itself never depends on the AI note; say why it is missing instead of hiding it.
      if (data.ai?.error) toast.warning(`AI citability note: ${data.ai.error}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function copyBrief() {
    if (!audit) return;
    try {
      await navigator.clipboard.writeText(buildFixBrief(audit));
      toast.success('Fix brief copied as Markdown');
    } catch {
      toast.error('Could not copy: use Download .md instead');
    }
  }

  function downloadBrief() {
    if (!audit) return;
    const blob = new Blob([buildFixBrief(audit)], { type: 'text/markdown;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = briefFileName(audit.url);
    a.click();
    URL.revokeObjectURL(href);
  }

  const findings = (audit?.findings ?? {}) as SiteFindings;
  const changeByUrl = overallChangeByUrl(allRows);
  const siteScope = isSiteScope(findings.scope) ? findings.scope : null;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-muted-foreground">
        <RefreshCw className="h-5 w-5 animate-spin mr-2" /> Loading...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {audit && <ScoreOverview audit={audit} />}

      {/* Header */}
      <div className="space-y-3">
        <div>
          <h2 className="text-2xl font-semibold flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-purple-400" />
            AI Visibility
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Measures how likely AI systems (ChatGPT, Claude, Perplexity) are to cite your site.
          </p>
        </div>
        <div className="flex gap-2">
          <Input
            placeholder={defaultUrl || 'https://example.com/page-to-analyze'}
            value={auditUrl}
            onChange={e => setAuditUrl(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && !running && runAudit()}
            disabled={running}
            className="max-w-lg"
          />
          <Button onClick={runAudit} disabled={running || !auditUrl.trim()} className="shrink-0">
            <RefreshCw className={`h-4 w-4 mr-2 ${running ? 'animate-spin' : ''}`} />
            {running ? 'Analyzing…' : audit ? 'Run new audit' : 'Run audit'}
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground -mt-4">
        A home page URL audits the site: up to 15 pages sampled by section from the sitemap. Any other URL audits that page only.
      </p>

      {!audit ? (
        <Card className="border-dashed">
          <CardContent className="py-16 text-center text-muted-foreground">
            <Sparkles className="h-10 w-10 mx-auto mb-4 opacity-30" />
            <p className="font-medium">No audit yet</p>
            <p className="text-sm mt-1">Click "Run audit" to analyze AI visibility.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Fix brief: the hand-off to the audited site's developers */}
          <Card className="border-primary/30 bg-primary/5">
            <CardContent className="pt-5 flex flex-col lg:flex-row lg:items-center gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm">
                  Results for <span className="font-mono break-all">{audit.url}</span>
                  {!isOnSite(audit.url, siteDomain) && <span className="text-muted-foreground"> (not this site: run an audit to see your own page)</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {findings?.scope?.mode === 'site' && siteScope ? siteScopeLine(siteScope) : auditScopeLine(audit.url)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="text-xs">{pageLanguageLabel(audit.citability_details, audit.score_version)}</Badge>
                  {audit.score_version < 3 && (
                    <span className="text-xs text-muted-foreground">Re-run the audit for language-aware scoring.</span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Send the fix brief to the site's developers or their coding assistant: every action with evidence,
                  the change and a check, plus drafts built from the page's own HTML.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <Button size="sm" onClick={copyBrief}>
                  <ClipboardCopy className="h-4 w-4 mr-2" /> Copy fix brief
                </Button>
                <Button size="sm" variant="outline" onClick={downloadBrief}>
                  <Download className="h-4 w-4 mr-2" /> Download .md
                </Button>
              </div>
            </CardContent>
          </Card>
          {siteScope && <SiteAuditCard scope={siteScope} findings={findings} />}
          <SinceLastAuditCard audit={audit} history={history} />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Crawler access */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Bot className="h-4 w-4" /> AI Crawler access
                </CardTitle>
                <CardDescription>
                  {audit.has_llms_txt
                    ? <span className="text-green-400 flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> llms.txt found</span>
                    : <span className="text-yellow-400 flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> No llms.txt</span>}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {KEY_CRAWLERS.map(crawler => (
                  <div key={crawler} className="flex items-center justify-between py-1.5 px-3 rounded-md bg-muted/30">
                    <span className="text-sm font-mono">
                      {crawler}
                      {ROBOTS_TOKEN.has(crawler) && (
                        <span className="ml-2 font-sans text-xs text-muted-foreground" title="A robots.txt rule only: no crawler visits with this name. It controls use of Google's crawl for Gemini.">
                          robots.txt token
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      {CRAWLER_ICON(audit.crawler_access[crawler] ?? 'unknown')}
                      <span className="text-xs text-muted-foreground capitalize">
                        {audit.crawler_access[crawler] ?? 'unknown'}
                      </span>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Schema types */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Code2 className="h-4 w-4" /> Schema.org markup
                </CardTitle>
                <CardDescription>Structured data that helps AI understand the content</CardDescription>
              </CardHeader>
              <CardContent>
                {audit.schema_types.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {audit.schema_types.map(type => (
                      <Badge key={type} variant="secondary">{type}</Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground flex items-center gap-2">
                    <XCircle className="h-4 w-4 text-red-400" />
                    No JSON-LD found
                  </p>
                )}
                {(audit.findings.wordCount as number) > 0 && (
                  <div className="mt-4 pt-4 border-t space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Words in the HTML response</span>
                      <span>
                        {audit.findings.wordCount as number}
                        {(audit.findings.noscriptWords as number) > 0 && (
                          <span className="text-muted-foreground"> (incl. {audit.findings.noscriptWords as number} noscript)</span>
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">H1 headings</span>
                      <span>{audit.findings.h1Count as number}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">H2 headings</span>
                      <span>{audit.findings.h2Count as number}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Meta description</span>
                      <span>{(audit.findings.metaDescription as string)?.length > 0 ? '✓' : '—'}</span>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* UA probe (score v4) + observed answers from the server paths */}
          {uaProbe && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Bot className="h-4 w-4" /> Bot user-agent probe
                </CardTitle>
                <CardDescription>{uaProbe.note}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="hidden sm:grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,1.5fr)] gap-3 px-3 text-xs text-muted-foreground">
                  <span>Bot</span>
                  <span>Probe from CortIQ servers</span>
                  <span>{probeOnSite ? 'Responses that reached your server/Worker (30 days)' : 'Your server data'}</span>
                </div>
                {uaProbe.results.map((r) => {
                  const o = observed.find((x) => x.bot_name === r.bot);
                  return (
                    <div key={r.bot} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,1.5fr)] gap-1 sm:gap-3 py-1.5 px-3 rounded-md bg-muted/30 text-sm">
                      <span className="font-mono">
                        {r.bot}
                        <span className="ml-2 font-sans text-xs text-muted-foreground">{r.category}</span>
                      </span>
                      <span>
                        <span className={`capitalize ${PROBE_STATUS_CLASS[r.status]}`}>
                          {r.status === 'blocked' ? 'Possibly blocked' : r.status}
                        </span>
                        <span className="text-xs text-muted-foreground"> · {PROBE_REASON[r.reason]}{r.httpStatus != null ? ` (HTTP ${r.httpStatus})` : ''}</span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {probeOnSite ? observedSummary(o) : 'Not this site'}
                      </span>
                    </div>
                  );
                })}
                <p className="text-xs text-muted-foreground pt-2">
                  Normal fetch: {uaProbe.baseline.httpStatus != null ? `HTTP ${uaProbe.baseline.httpStatus}` : 'no answer'}.
                  {' '}Server data counts requests with the bot's user agent that reached your server adapter or Cloudflare Worker.
                  A request a CDN or WAF stops before that is never seen there.
                  {probeOnSite && !hasObserved && (
                    <>
                      {' '}No server data yet: install a server adapter or the Cloudflare Worker to see what your site answered.
                      {onNavigateToIntegrations && (
                        <Button variant="link" size="sm" className="h-auto p-0 ml-1 text-xs" onClick={onNavigateToIntegrations}>
                          Open integrations
                        </Button>
                      )}
                    </>
                  )}
                </p>
              </CardContent>
            </Card>
          )}

          {/* Passage citability (score v2) */}
          {audit.citability_details && audit.citability_details.top.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Quote className="h-4 w-4" /> Most citable passages
                </CardTitle>
                <CardDescription>
                  How likely an AI answer is to quote each section: a direct answer early, concrete numbers and sources,
                  and text that makes sense on its own. {audit.citability_details.optimalLengthPassages} of {audit.citability_details.passages} passages
                  are in the 134–167 word range AI answers quote most. {citabilityLanguageNote(audit.citability_details, audit.score_version)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {audit.citability_details.top.slice(0, 3).map((p, i) => (
                  <div key={i} className="rounded-md bg-muted/30 p-3">
                    <div className="flex items-center justify-between gap-3 mb-1">
                      <span className="text-sm font-medium truncate">{p.heading}</span>
                      <span className={`text-sm font-semibold ${SCORE_COLOR(p.total)}`}>{p.total} · {p.grade}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{p.preview}</p>
                  </div>
                ))}
                {(() => {
                  const shown = new Set(audit.citability_details.top.slice(0, 3).map((p) => `${p.heading}|${p.preview}`));
                  const weak = audit.citability_details.bottom.filter((p) => p.total < 65 && p.wordCount >= MIN_PASSAGE_WORDS && !shown.has(`${p.heading}|${p.preview}`)).slice(0, 3);
                  if (!weak.length) return null;
                  return (
                    <>
                      <p className="text-sm font-medium pt-2">Weakest passages</p>
                      {weak.map((p, i) => (
                        <div key={`w${i}`} className="rounded-md bg-muted/30 p-3">
                          <div className="flex items-center justify-between gap-3 mb-1">
                            <span className="text-sm font-medium truncate">{p.heading}</span>
                            <span className={`text-sm font-semibold ${SCORE_COLOR(p.total)}`}>{p.total} · {p.grade}</span>
                          </div>
                          <p className="text-xs text-muted-foreground">{p.preview}</p>
                          {p.signals && <p className="text-xs mt-1">{signalLine(p.signals)}</p>}
                        </div>
                      ))}
                      <p className="text-xs text-muted-foreground">The fix brief lists what each passage lacks, with its own values.</p>
                    </>
                  );
                })()}
              </CardContent>
            </Card>
          )}

          {/* Claude citability analysis */}
          {audit.citability_analysis && (
            <Card className="border-purple-500/20 bg-purple-500/5">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-purple-400" /> Claude Citability Analysis
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm leading-relaxed">{audit.citability_analysis}</p>
              </CardContent>
            </Card>
          )}

          {/* Recommendations */}
          {audit.recommendations.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" />
                  Actions ({audit.recommendations.length})
                </CardTitle>
                <CardDescription>Sorted by priority — fix High issues first. All of them are in the fix brief above.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {[...audit.recommendations]
                  .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3))
                  .map((rec, i) => (
                  <div key={i} className="rounded-lg border bg-card overflow-hidden">
                    <button
                      className="w-full text-left px-4 py-3 flex items-center justify-between gap-3 hover:bg-muted/30 transition-colors"
                      onClick={() => setExpanded(expanded === `rec-${i}` ? null : `rec-${i}`)}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Badge className={`shrink-0 text-xs border ${PRIORITY_BADGE[rec.priority] ?? ''}`}>
                          {rec.priority.toUpperCase()}
                        </Badge>
                        <span className="text-sm font-medium truncate">{rec.issue}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge variant="outline" className="text-xs">{rec.category}</Badge>
                        {expanded === `rec-${i}` ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </div>
                    </button>
                    {expanded === `rec-${i}` && (
                      <>
                        <Separator />
                        <div className="px-4 py-3 text-sm text-muted-foreground bg-muted/20">
                          <span className="font-medium text-foreground">Fix: </span>
                          {rec.fix}
                          {rec.urls && rec.urls.length > 0 && (
                            <div className="mt-2">
                              <span className="font-medium text-foreground">
                                {rec.section ? `Sampled pages in ${rec.section}:` : 'URLs:'}
                              </span>
                              <ul className="mt-1 space-y-0.5">
                                {rec.urls.map(u => <li key={u} className="font-mono text-xs break-all">{u}</li>)}
                              </ul>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Footer metadata */}
          <p className="text-xs text-muted-foreground text-right">
            Last audit: {new Date(audit.created_at).toLocaleString('en-GB')}
            {audit.audit_duration_ms && ` · ${(audit.audit_duration_ms / 1000).toFixed(1)}s`}
            {' · '}<span className="font-mono">{audit.url}</span>
          </p>
        </>
      )}

      {/* Agent readiness: Lighthouse runs in a real browser, which this audit does not */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Bot className="h-4 w-4" /> Agent readiness (Lighthouse)
          </CardTitle>
          <CardDescription>
            AI agents that browse (ChatGPT agent, Claude in Chrome, AI browsers) read the page's accessibility tree and
            click its buttons and forms. Chrome's Lighthouse has an "Agentic Browsing" category that checks this in a
            real browser; the audit above reads raw HTML only.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-decimal pl-5 space-y-1">
            <li>Open the page in Chrome, right-click and choose <span className="font-medium">Inspect</span>.</li>
            <li>Open the <span className="font-medium">Lighthouse</span> tab (under » if it is hidden).</li>
            <li>Under Categories, tick <span className="font-medium">Agentic Browsing</span>.</li>
            <li>Click <span className="font-medium">Analyze page load</span>. It takes 5–10 seconds.</li>
          </ol>
          <div className="space-y-1">
            <p className="text-muted-foreground">
              Lighthouse tests one screen width per run, and a button can exist only in the mobile menu or only on desktop. Run both from a terminal:
            </p>
            <p className="text-xs">Mobile (default, emulated {LIGHTHOUSE_WIDTHS.mobile} px wide):</p>
            <pre className="rounded-md bg-muted/30 p-2 text-xs font-mono whitespace-pre-wrap break-all">{lighthouseCommands(audit?.url ?? auditUrl).mobile}</pre>
            <p className="text-xs">Desktop ({LIGHTHOUSE_WIDTHS.desktop} px wide):</p>
            <pre className="rounded-md bg-muted/30 p-2 text-xs font-mono whitespace-pre-wrap break-all">{lighthouseCommands(audit?.url ?? auditUrl).desktop}</pre>
          </div>
          <div className="rounded-md bg-muted/30 p-3 space-y-1 text-muted-foreground">
            <p><span className="font-medium text-foreground">Accessibility tree:</span> every button, link and form field needs a name an agent can read (e.g. icon buttons need an aria-label).</p>
            <p><span className="font-medium text-foreground">Layout shift (CLS):</span> content that jumps while loading makes an agent click the wrong thing.</p>
            <p><span className="font-medium text-foreground">llms.txt:</span> a heading, a summary and Markdown links to key pages; the AI access score above checks the same.</p>
            <p><span className="font-medium text-foreground">ARD manifest:</span> <span className="font-mono">/.well-known/ard.json</span> (Lighthouse 13.5+; older location <span className="font-mono">/.well-known/ai-catalog.json</span>) listing the site's APIs and MCP servers for agents. Not applicable when the site has none.</p>
            <p><span className="font-medium text-foreground">WebMCP:</span> forms and tools exposed to agents through the browser. Listed in the report, not scored yet.</p>
          </div>
          <p className="text-xs text-muted-foreground">
            Which checks count towards the score changes between Lighthouse versions; the report shows the current list.{' '}
            <a
              href="https://developer.chrome.com/docs/lighthouse/overview"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-400 hover:underline inline-flex items-center gap-1"
            >
              Lighthouse docs <ExternalLink className="h-3 w-3" />
            </a>
          </p>
        </CardContent>
      </Card>

      {/* Audited pages */}
      {pages.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <CalendarClock className="h-4 w-4" /> Audited pages
            </CardTitle>
            <CardDescription>Last-modified date extracted from each page — freshness at a glance</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground text-xs">
                    <th className="text-left px-4 py-2 font-medium">Page</th>
                    <th className="text-center px-4 py-2 font-medium w-24">GEO</th>
                    <th className="text-center px-4 py-2 font-medium w-24" title="GEO score change since the previous audit of the URL with the same score model">Change</th>
                    <th className="text-center px-4 py-2 font-medium w-24">Freshness</th>
                    <th className="text-left px-4 py-2 font-medium w-36">Last modified</th>
                    <th className="text-left px-4 py-2 font-medium w-36">Audited</th>
                  </tr>
                </thead>
                <tbody>
                  {pages.map(page => (
                    <tr key={page.url} className="border-b last:border-0 hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-2.5">
                        <a
                          href={page.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:underline flex items-center gap-1 max-w-xs truncate"
                        >
                          <span className="truncate">{page.url.replace(/^https?:\/\//, '')}</span>
                          <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                        </a>
                        {!isOnSite(page.url, siteDomain) && (
                          <Badge variant="outline" className="mt-1 text-[10px]">Other site</Badge>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <span className={`font-semibold ${SCORE_COLOR(page.overall_score)}`}>{page.overall_score}</span>
                      </td>
                      <td className="px-4 py-2.5 text-center text-xs">
                        {(() => {
                          const d = changeByUrl.get(page.url);
                          return d == null
                            ? <span className="text-muted-foreground opacity-50">—</span>
                            : <span className={d > 0 ? 'text-green-400' : d < 0 ? 'text-red-400' : 'text-muted-foreground'}>{formatDiff(d)}</span>;
                        })()}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <span className={`font-semibold ${SCORE_COLOR(page.freshness_score)}`}>{page.freshness_score}</span>
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">
                        {page.page_last_modified
                          ? new Date(page.page_last_modified).toLocaleDateString('en-GB')
                          : <span className="text-xs opacity-50">not found</span>}
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground text-xs">
                        {new Date(page.created_at).toLocaleDateString('en-GB')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Google Search Console – Generative AI Performance */}
      <div className="space-y-2">
        <h3 className="text-lg font-semibold">Google AI Search Performance</h3>
        <p className="text-sm text-muted-foreground">
          Impressions from AI Overviews, AI Mode, and Discover AI — fetched from your GSC connection.
        </p>
        <GSCAIPerformanceSection siteId={siteId} onNavigateToIntegrations={onNavigateToIntegrations} />
      </div>
    </div>
  );
}
