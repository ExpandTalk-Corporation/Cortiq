// src/components/dashboard/widgets/Sparkline.tsx
import { Line, LineChart, ResponsiveContainer } from 'recharts';

/** A null is a day without a value: the line breaks there. */
export function Sparkline({ data, className }: { data: (number | null)[]; className?: string }) {
  if (data.length < 2) return <div className={className} style={{ height: 40 }} aria-hidden="true" />;
  const points = data.map((v, i) => ({ i, v }));
  // A value between two gaps has no line to sit on, so it gets a dot.
  const alone = (i: number) => data[i] !== null && (data[i - 1] ?? null) === null && (data[i + 1] ?? null) === null;
  return (
    <div className={className} style={{ height: 40 }} aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points}>
          <Line type="monotone" dataKey="v" stroke="hsl(var(--primary))" strokeWidth={2} connectNulls={false}
            dot={({ cx, cy, index }) => (alone(index) ? <circle key={index} cx={cx} cy={cy} r={2} fill="hsl(var(--primary))" /> : <g key={index} />)} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
