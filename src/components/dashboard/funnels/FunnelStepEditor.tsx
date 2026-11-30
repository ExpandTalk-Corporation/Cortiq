import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { FUNNEL_COPY, cleanStepPath, newStep, type FunnelMatch, type FunnelStep } from '@/lib/funnelSteps';

type Props = { steps: FunnelStep[]; onChange: (steps: FunnelStep[]) => void };

// Props are edited as one "key=value" per line; numbers and true/false keep their type.
function propsToText(p: FunnelMatch['props']): string {
  return Object.entries(p ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
}
function textToProps(t: string): FunnelMatch['props'] {
  const out: Record<string, string | number | boolean> = {};
  for (const line of t.split('\n')) {
    const i = line.indexOf('=');
    if (i < 1) continue;
    const k = line.slice(0, i).trim();
    const raw = line.slice(i + 1).trim();
    out[k] = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }
  return Object.keys(out).length ? out : undefined;
}

export function FunnelStepEditor({ steps, onChange }: Props) {
  const set = (i: number, s: FunnelStep) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...steps];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  const setMatch = (i: number, patch: Partial<FunnelMatch>) => {
    const match: FunnelMatch = { ...steps[i].match, ...patch };
    // An empty field means "any": drop the key so funnel_step_match ignores it.
    if (!match.event_name) delete match.event_name;
    if (!match.page_path) delete match.page_path;
    if (!match.props) delete match.props;
    set(i, { ...steps[i], match });
  };

  return (
    <div className="space-y-4">
      {steps.map((s, i) => (
        <div key={i} className="rounded-md border p-3 space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground w-6">{i + 1}.</span>
            <Input aria-label={`Step ${i + 1} name`} placeholder="Step name" value={s.name}
              onChange={(e) => set(i, { ...s, name: e.target.value })} />
            <Button variant="ghost" size="icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="h-4 w-4" /></Button>
            <Button variant="ghost" size="icon" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="h-4 w-4" /></Button>
            <Button variant="ghost" size="icon" disabled={steps.length <= 2} onClick={() => onChange(steps.filter((_, j) => j !== i))} aria-label="Remove step"><Trash2 className="h-4 w-4" /></Button>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <Label>Event</Label>
              <Input placeholder="page_view, add_to_cart …" value={s.match.event_name ?? ''}
                onChange={(e) => setMatch(i, { event_name: e.target.value.trim() })} />
            </div>
            <div className="space-y-1">
              <Label>Page</Label>
              <div className="flex gap-2">
                <Select value={s.match.path_match ?? 'exact'} onValueChange={(v) => setMatch(i, { path_match: v as 'exact' | 'prefix' })}>
                  <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="exact">is</SelectItem>
                    <SelectItem value="prefix">starts with</SelectItem>
                  </SelectContent>
                </Select>
                {/* The path is cleaned like funnel_clean_path when the field loses focus, and again on save. */}
                <Input placeholder="/checkout" value={s.match.page_path ?? ''}
                  onChange={(e) => setMatch(i, { page_path: e.target.value.trim() })}
                  onBlur={(e) => setMatch(i, { page_path: cleanStepPath(e.target.value.trim()) })} />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Properties (key=value per line)</Label>
              {/* Uncontrolled while typing; the key remounts it when the props change from outside (move, reload). */}
              <Textarea key={`${i}:${propsToText(s.match.props)}`} rows={2}
                placeholder="item_category=shoes" defaultValue={propsToText(s.match.props)}
                onBlur={(e) => setMatch(i, { props: textToProps(e.target.value) })} />
            </div>
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">{FUNNEL_COPY.prefixHint}</p>
      <Button variant="outline" size="sm" disabled={steps.length >= 10} onClick={() => onChange([...steps, newStep()])}>
        <Plus className="h-4 w-4 mr-1" /> Add step
      </Button>
    </div>
  );
}
