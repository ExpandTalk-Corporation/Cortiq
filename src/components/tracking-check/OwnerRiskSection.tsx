// Owner-only risk section (spec 2026-12-12 §5): all five levels, page sensitivity and CortIQ's suggestions for the
// signed-in owner's own run. Never rendered by ReportView or the shared report (owner-risk-boundaries.test.mjs).
import { Link } from 'react-router-dom';
import { useOwnerRisk, useSensitivePaths } from '@/hooks/usePrivacyRisk';
import { applyDecisions } from '../../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import type { OwnerRiskObservation } from '../../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import { CLASS_TITLE, LEVEL_LABEL } from '../../../supabase/functions/_shared/privacy-intel/risk.ts';
import { STATE_LABEL } from '../../../supabase/functions/_shared/tracking-check/report.ts';
import {
  ACCEPT_STATE_NOTE, ART9_LABEL, OWNER_RISK_DISCLAIMER, DECISIONS_NOTE, EVENT_NOTE, OWNER_RISK_HEADING, PREVIEW_NOTE, UNCONFIRMED_LEVEL, UNCONFIRMED_NOTE, UNDETERMINED_NOTE, scopeLine,
} from '../../../supabase/functions/_shared/privacy-intel/owner-copy.ts';

const levelClass = (l: number) => (l >= 5 ? 'text-destructive font-semibold' : l === 4 ? 'font-semibold' : '');

function Row({ o }: { o: OwnerRiskObservation }) {
  return (
    <li className="space-y-1 border-t py-2 text-sm">
      <div className="flex flex-wrap gap-2">
        {o.confirmed
          ? <span className={levelClass(o.level)}>{LEVEL_LABEL[o.level]}</span>
          : <span className="font-semibold">{o.level === 5 ? UNCONFIRMED_LEVEL : `${LEVEL_LABEL[o.level]} (unconfirmed — review)`}</span>}
        <span>{CLASS_TITLE[o.cls]}</span>
        <span className="text-muted-foreground">{STATE_LABEL[o.state]}</span>
        <code className="break-all">{o.host}{o.endpoint ?? ''}</code>
      </div>
      {o.cls === 'sensitive_transfer' && (
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          {o.category && <li>{ART9_LABEL[o.category]}{o.term ? ` — matched term "${o.term}"` : ''}</li>}
          {o.pageParams.length > 0 && <li>Page parameters sent: {o.pageParams.join(', ')}</li>}
          {o.referrer && <li>The page's referrer policy sends the full page address.</li>}
          {o.eventName && <li>{EVENT_NOTE}</li>}
          {!o.confirmed && <li>{UNCONFIRMED_NOTE}</li>}
          {o.state === 'accept' && <li>{ACCEPT_STATE_NOTE}</li>}
        </ul>
      )}
    </li>
  );
}

export function OwnerRiskSection({ runId }: { runId: string }) {
  const owner = useOwnerRisk(runId, true);
  const paths = useSensitivePaths(owner.data?.site_id, !!owner.data);
  if (!owner.data) return null;
  const section = applyDecisions(owner.data.data,
    (paths.data ?? []).map((r) => ({ pattern: r.path_pattern, category: r.category, status: r.status })));

  return (
    <section className="mt-8 space-y-3 rounded-md border p-4" aria-labelledby="owner-risk-heading">
      <h2 id="owner-risk-heading" className="text-lg font-semibold">{OWNER_RISK_HEADING}</h2>
      <p className="text-xs text-muted-foreground">{PREVIEW_NOTE}</p>
      <p className="text-sm">{scopeLine(section.pagesTested)}</p>
      <p className="text-xs text-muted-foreground">{DECISIONS_NOTE}</p>
      {section.suggestions.length > 0 && (
        <p className="text-sm">
          CortIQ suggests {section.suggestions.length} {section.suggestions.length === 1 ? 'page' : 'pages'} for review.{' '}
          <Link to="/dashboard?tab=setup" className="underline">Review under Setup → Sensitive pages</Link>
        </p>
      )}
      {section.pages.map((p) => (
        <div key={p.path} className="space-y-1">
          <h3 className="font-medium"><code className="break-all">{p.path}</code>
            {p.sensitivity.category && <span className="ml-2 text-sm font-normal">{ART9_LABEL[p.sensitivity.category]}
              {p.sensitivity.level === 'suggested' ? ' (suggested)' : p.sensitivity.source === 'preset' ? ' (industry preset)' : ' (confirmed by you)'}</span>}
            {p.sensitivity.checkManually && p.sensitivity.level === 'none' && <span className="ml-2 text-xs text-muted-foreground">Check manually</span>}
          </h3>
          <ul>{p.observations.map((o, i) => <Row key={`${o.cls}-${o.state}-${o.host}-${i}`} o={o} />)}</ul>
          {p.undetermined.length > 0 && (
            <p className="text-xs text-muted-foreground">{UNDETERMINED_NOTE} {[...new Set(p.undetermined.map((u) => u.host))].join(', ')}</p>
          )}
        </div>
      ))}
      {section.truncated && <p className="text-xs text-muted-foreground">Only the first observations are shown.</p>}
      <p className="text-xs text-muted-foreground">{OWNER_RISK_DISCLAIMER}</p>
    </section>
  );
}
