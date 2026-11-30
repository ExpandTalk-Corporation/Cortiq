import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { percent, type FunnelReportStep } from '@/lib/funnelSteps';

/** Visits per step, with conversion from the previous step and drop-off under each bar. */
export function FunnelChart({ steps }: { steps: FunnelReportStep[] }) {
  const rows = steps.map((s) => ({ ...s, label: `${s.index}. ${s.name}` }));
  return (
    <div className="space-y-4">
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} interval={0} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
            <Tooltip
              formatter={(v: number) => [v, 'Visits']}
              labelFormatter={(l: string) => l}
            />
            <Bar dataKey="visits" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="w-full text-sm">
        <thead className="text-muted-foreground">
          <tr>
            <th className="text-left font-normal py-1">Step</th>
            <th className="text-right font-normal">Visits</th>
            <th className="text-right font-normal">From previous</th>
            <th className="text-right font-normal">From step 1</th>
            <th className="text-right font-normal">Drop-off</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.index} className="border-t">
              <td className="py-1">{s.index}. {s.name}</td>
              <td className="text-right">{s.visits}</td>
              <td className="text-right">{percent(s.conversion_from_previous)}</td>
              <td className="text-right">{percent(s.conversion_from_first)}</td>
              <td className="text-right">{s.drop_off ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
