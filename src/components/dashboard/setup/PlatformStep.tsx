import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { PLATFORMS, type SetupPlatform } from '@/lib/setupMode';

export function PlatformStep({ value, onChange }: { value?: SetupPlatform; onChange: (p: SetupPlatform) => void }) {
  return (
    <div className="space-y-2">
      <Label>How is the site built?</Label>
      <RadioGroup value={value ?? ''} onValueChange={(v) => onChange(v as SetupPlatform)} className="grid gap-2 sm:grid-cols-2">
        {PLATFORMS.map((p) => (
          <label key={p.value} htmlFor={`platform-${p.value}`}
            className={`flex items-start gap-3 rounded-md border p-3 cursor-pointer ${value === p.value ? 'border-primary bg-primary/5' : ''}`}>
            <RadioGroupItem id={`platform-${p.value}`} value={p.value} className="mt-0.5" />
            <span>
              <span className="block text-sm font-medium">{p.label}</span>
              <span className="block text-xs text-muted-foreground">{p.description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </div>
  );
}
