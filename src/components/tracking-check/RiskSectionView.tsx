// Spec 2026-12-12 §5: the public "CortIQ's technical risk assessment" — levels 1–4 only. The boundary test in
// tracking-check-risk-section.test.mjs keeps the logged-in-only axis out of this file.
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DISCLAIMER } from '@/lib/jurisdiction';
import { CLASS_TEXT, CLASS_TITLE, LEVEL_LABEL, PUBLIC_CLASSES } from '../../../supabase/functions/_shared/privacy-intel/risk.ts';
import { STATE_LABEL } from '../../../supabase/functions/_shared/tracking-check/report.ts';
import type { RiskSection } from '../../../supabase/functions/_shared/tracking-check/risk-section.ts';

const ROWS_SHOWN = 15;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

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
          {plural(section.pagesTested, 'page tested', 'pages tested')}. Pages not tested are not included.
          {rows.length === 0 && ' None of the observations below were seen on the tested pages.'}
          {section.truncated && ` Showing the first ${rows.length} observations.`}
        </p>
      </CardHeader>
      <CardContent className="space-y-4 overflow-x-auto">
        {rows.length > 0 && (
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Level</th>
                <th className="py-2 pr-3 font-medium">Observation</th>
                <th className="py-2 pr-3 font-medium">Page</th>
                <th className="py-2 pr-3 font-medium">When</th>
                <th className="py-2 font-medium">Where</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.cls}|${r.path}|${r.state}|${r.host}|${r.name ?? ''}`} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3">
                    <Badge variant={r.level >= 4 ? 'destructive' : 'secondary'}>{r.level} · {LEVEL_LABEL[r.level]}</Badge>
                  </td>
                  <td className="py-2 pr-3">{CLASS_TITLE[r.cls]}</td>
                  <td className="max-w-[220px] break-all py-2 pr-3 text-muted-foreground">{r.path}</td>
                  <td className="py-2 pr-3">{STATE_LABEL[r.state]}</td>
                  <td className="max-w-[320px] py-2">
                    <div className="break-all font-medium">{r.host}{r.endpoint ?? ''}</div>
                    {(r.name || r.identifier) && (
                      <div className="text-xs text-muted-foreground">
                        {r.name ? `Name: ${r.name}` : ''}{r.name && r.identifier ? ' · ' : ''}
                        {r.identifier ? `Identifier: ${r.identifier.replace(/^(param|cookie):/, '')}` : ''}
                      </div>
                    )}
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
        <p className="text-xs text-muted-foreground">Rules version {section.version}. {DISCLAIMER}</p>
      </CardContent>
    </Card>
  );
}
