// Compliance Center: platform admins only, read-only. No approve button and no emergency stop:
// approving a rule is a reviewed commit with a jurist review (docs/runbooks/jurisdiction-enforcement.md).
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DISCLAIMER, MARKETS, PACK_VERSION, PURPOSES } from '@/lib/jurisdiction';
import { MARKET_LABEL, PURPOSE_LABEL, RULE_STATUS_LABEL } from '@/lib/marketStatus';
import { NOT_YET_WIRED, marketsForCountry, rulesMatrix, type MatrixCell } from '@/lib/jurisdictionAdmin';
import { useIsPlatformAdmin, useJurisdictionAdminOverview } from '@/hooks/useJurisdictionAdmin';

const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');
const OUTCOME_LABEL: Record<string, string> = {
  allowed: 'allowed', allowed_unless_opt_out: 'allowed unless opt-out', needs_opt_in: 'opt-in', blocked: 'blocked',
};

function Cell({ cell }: { cell: MatrixCell }) {
  return (
    <td className="border-t px-2 py-2 align-top">
      <div className="text-xs">{cell.baseline ? 'Baseline (opt-in)' : OUTCOME_LABEL[cell.effective]}</div>
      {cell.rules.map((r) => (
        <div key={r.id} className="mt-1 space-y-0.5">
          <Badge variant={r.production ? 'default' : 'outline'} className="text-[10px]">{RULE_STATUS_LABEL[r.status]}</Badge>
          <div className="text-[11px] text-muted-foreground" title={r.id}>
            {r.id} v{r.version}: {OUTCOME_LABEL[r.outcome]}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {r.approvedAt ? `Approved ${r.approvedAt} by ${r.approvedBy}, review due ${r.reviewDue}` : 'No jurist approval'}
            {r.sourcesChecked && ` · ${r.sourceCount} sources, checked ${r.sourcesChecked}`}
            {r.uncertaintyCount > 0 && ` · ${r.uncertaintyCount} open questions`}
          </div>
        </div>
      ))}
    </td>
  );
}

export function ComplianceCenter() {
  const admin = useIsPlatformAdmin();
  const isAdmin = admin.data === true;
  const q = useJurisdictionAdminOverview(isAdmin);
  if (!isAdmin) return null;

  const matrix = rulesMatrix();
  const cell = (m: string, p: string) => matrix.find((c) => c.market === m && c.purpose === p)!;
  const d = q.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Compliance Center <Badge variant="outline" className="text-[10px]">Platform admins</Badge>
        </CardTitle>
        <CardDescription>
          Read-only. Rule pack {PACK_VERSION}. Approving a rule is a reviewed commit with a jurist review, never a button
          here. {DISCLAIMER}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-8">
        <section>
          <h4 className="mb-2 text-sm font-medium">Rules per market and purpose</h4>
          <p className="mb-2 text-xs text-muted-foreground">
            Only approved internally or reviewed by counsel applies on customer sites; drafts and rules in review apply only on
            test sites. Without such a rule the opt-in baseline decides.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">Market</th>
                  {PURPOSES.map((p) => <th key={p} className="px-2 py-2 font-medium">{PURPOSE_LABEL[p]}</th>)}
                </tr>
              </thead>
              <tbody>
                {MARKETS.map((m) => (
                  <tr key={m}>
                    <td className="border-t py-2 pr-2 align-top font-medium">{MARKET_LABEL[m]}</td>
                    {PURPOSES.map((p) => <Cell key={p} cell={cell(m, p)} />)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h4 className="mb-2 text-sm font-medium">Shadow outcome, all sites</h4>
          <p className="mb-2 text-xs text-muted-foreground">
            Last {d?.days ?? 30} days (from {d?.from ?? '…'}), daily counts from jurisdiction_decisions_daily. "Would stop" is
            what the shadow decisions would drop if enforcement were switched on; "Dropped" is already dropped (the customer's
            own Off, or a function in JURISDICTION_ENFORCE). Countries come from signed edge geo only; the log keeps no
            region, so the US and Canada are not split into their sub-markets.
          </p>
          {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {q.error && <p className="text-sm text-destructive">Could not load: {(q.error as Error).message}</p>}
          {d && (d.shadow.length === 0 ? <p className="text-sm text-muted-foreground">No decisions logged in this period.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-2 font-medium">Function</th><th className="px-2 font-medium">Purpose</th>
                    <th className="px-2 font-medium">Country</th><th className="px-2 font-medium">Market</th>
                    <th className="px-2 text-right font-medium">Decisions</th><th className="px-2 text-right font-medium">Would stop</th>
                    <th className="px-2 text-right font-medium">Dropped</th><th className="pl-2 text-right font-medium">Sites</th>
                  </tr>
                </thead>
                <tbody>
                  {d.shadow.map((r) => {
                    const ms = marketsForCountry(r.country);
                    return (
                      <tr key={`${r.fn}|${r.purpose}|${r.country}`} className="border-t">
                        <td className="py-1.5 pr-2 font-mono text-xs">{r.fn}</td>
                        <td className="px-2">{PURPOSE_LABEL[r.purpose as keyof typeof PURPOSE_LABEL] ?? r.purpose}</td>
                        <td className="px-2">{r.country || 'Unknown'}</td>
                        <td className="px-2 text-xs text-muted-foreground">{ms ? ms.map((m) => MARKET_LABEL[m]).join(' / ') : 'Unknown'}</td>
                        <td className="px-2 text-right">{fmt(r.decisions)}</td>
                        <td className="px-2 text-right">{fmt(r.wouldStop)} <span className="text-xs text-muted-foreground">({pct(r.wouldStop, r.decisions)})</span></td>
                        <td className="px-2 text-right">{fmt(r.enforcedDrops)}</td>
                        <td className="pl-2 text-right">{r.sites}</td>
                      </tr>
                    );
                  })}
                  <tr className="border-t font-medium">
                    <td className="py-1.5 pr-2" colSpan={4}>Total</td>
                    <td className="px-2 text-right">{fmt(d.totals.decisions)}</td>
                    <td className="px-2 text-right">{fmt(d.totals.wouldStop)} <span className="text-xs text-muted-foreground">({pct(d.totals.wouldStop, d.totals.decisions)})</span></td>
                    <td className="px-2 text-right">{fmt(d.totals.enforcedDrops)}</td>
                    <td className="pl-2" />
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
        </section>

        <section>
          <h4 className="mb-2 text-sm font-medium">Test sites</h4>
          <p className="mb-2 text-xs text-muted-foreground">Drafts and rules in review apply only on these sites.</p>
          {d && (d.testSites.length === 0 ? <p className="text-sm text-muted-foreground">No test sites flagged.</p> : (
            <ul className="space-y-1 text-sm">
              {d.testSites.map((t) => (
                <li key={t.siteId}>
                  <span className="font-medium">{t.domain}</span>
                  <span className="text-xs text-muted-foreground"> · flagged {t.flaggedAt.slice(0, 10)}{t.note ? ` · ${t.note}` : ''}</span>
                </li>
              ))}
            </ul>
          ))}
        </section>

        <section>
          <h4 className="mb-2 text-sm font-medium">Collectors not wired yet</h4>
          <p className="mb-2 text-xs text-muted-foreground">
            {NOT_YET_WIRED.length === 0 ? 'None. Every collector checks the customer\'s Off.' : "These do not call the gate, so a customer's Off does not reach them."}
          </p>
          <ul className="space-y-1 text-sm">
            {NOT_YET_WIRED.map((c) => (
              <li key={c.fn}>
                <span className="font-mono text-xs">{c.fn}</span>{' '}
                <Badge variant="outline" className="text-[10px]">{c.status === 'by_design' ? 'by design' : 'not assessed'}</Badge>
                <span className="text-xs text-muted-foreground"> {c.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      </CardContent>
    </Card>
  );
}
