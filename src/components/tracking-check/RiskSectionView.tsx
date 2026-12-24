// Spec 2026-12-12 §5: the public "CortIQ's technical risk assessment" — levels 1–4 only. The boundary test in
// tracking-check-risk-section.test.mjs keeps the logged-in-only axis out of this file.
import { useState } from 'react';
import { ScrollRegion } from '@/components/ScrollRegion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { CLASS_TEXT, CLASS_TITLE, LEVEL_LABEL, PUBLIC_CLASSES, RISK_DISCLAIMER, infrastructureNote } from '../../../supabase/functions/_shared/privacy-intel/risk.ts';
import { STATE_LABEL } from '../../../supabase/functions/_shared/tracking-check/report.ts';
import type { RiskSection } from '../../../supabase/functions/_shared/tracking-check/risk-section.ts';
import type { ConsentState } from '../../../supabase/functions/_shared/tracking-check/types.ts';
import { infrastructureVendorName } from '../../../supabase/functions/_shared/tracking-vendors.ts';

const ROWS_SHOWN = 15;
// m-5: a single tested page was never a "visit" (there is only one), so the plural wording's "each as separate
// visits" does not fit it; N > 1 keeps that sentence exactly as before.
const pagesTestedText = (n: number) => (n === 1
  ? '1 page tested, in a fresh test browser. Pages and situations not tested – logged-in pages, forms, other browsers, later changes – are not included.'
  : `${n} pages tested, each as separate visits in a fresh test browser. Pages and situations not tested – logged-in pages, forms, other browsers, later changes – are not included.`);
// Q4c: this view's own "When" wording for the two partial-consent states (STATE_LABEL in report.ts is shared
// with the by-tool matrix and stays unchanged); every other state falls back to STATE_LABEL.
const WHEN_LABEL: Partial<Record<ConsentState, string>> = {
  analytics_only: 'After accepting statistics only',
  marketing_only: 'After accepting marketing only',
};
const whenText = (s: ConsentState) => WHEN_LABEL[s] ?? STATE_LABEL[s];
// A CDN or bot-protection request before consent is a level-3 row by design; the note says what the registry knows.
const rowNote = (r: RiskSection['observations'][number]): string | null => {
  if (r.cls !== 'request_before_consent') return null;
  const name = infrastructureVendorName(r.vendorId);
  return name ? infrastructureNote(name) : null;
};

export function RiskSectionView({ section }: { section: RiskSection }) {
  const [all, setAll] = useState(false);
  const rows = section.observations;
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  const present = PUBLIC_CLASSES.filter((c) => rows.some((r) => r.cls === c));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{section.heading}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {pagesTestedText(section.pagesTested)}
          {rows.length === 0 && ' CortIQ saw none of the observation types below on the tested pages in this test. That is not a finding that the site has no privacy risks.'}
          {section.truncated && ` Showing the first ${rows.length} observations.`}
        </p>
      </CardHeader>
      <ScrollRegion label={section.heading} className="space-y-4 p-6 pt-0">
        {rows.length > 0 && (
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Observation</th>
                <th className="py-2 pr-3 font-medium">Page</th>
                <th className="py-2 pr-3 font-medium">When</th>
                <th className="py-2 pr-3 font-medium">Where</th>
                <th className="py-2 font-medium">Level</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.cls}|${r.path}|${r.state}|${r.host}|${r.name ?? ''}`} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3">{CLASS_TITLE[r.cls]}</td>
                  <td className="max-w-[220px] break-all py-2 pr-3 text-muted-foreground">{r.path}</td>
                  <td className="py-2 pr-3">{whenText(r.state)}</td>
                  <td className="max-w-[320px] py-2 pr-3">
                    <div className="break-all font-medium">{r.host}{r.endpoint ?? ''}</div>
                    {(r.name || r.identifier) && (
                      <div className="text-xs text-muted-foreground">
                        {r.name ? `Name: ${r.name}` : ''}{r.name && r.identifier ? ' · ' : ''}
                        {r.identifier ? `Identifier: ${r.identifier.replace(/^(param|cookie):/, '')}` : ''}
                      </div>
                    )}
                    {rowNote(r) && <div className="mt-1 text-xs text-muted-foreground">{rowNote(r)}</div>}
                  </td>
                  <td className="py-2">
                    <Badge variant="secondary">{r.level} · {LEVEL_LABEL[r.level]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > ROWS_SHOWN && (
          <Button variant="ghost" className="px-0" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length}`}
          </Button>
        )}
        <dl className="space-y-2 text-sm">
          {(present.length ? present : PUBLIC_CLASSES).map((c) => (
            <div key={c}>
              <dt className="font-medium">{CLASS_TITLE[c]}</dt>
              <dd className="text-muted-foreground">{CLASS_TEXT[c]}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">Rules version {section.version}. {RISK_DISCLAIMER}</p>
      </ScrollRegion>
    </Card>
  );
}
