import { Input } from '../../ui/input';
import { useWords } from '../../../lib/screen-words';

export function Late({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const words = useWords();
  const n = Number(value);
  return <label className="block space-y-1.5"><span className="text-[13px] font-medium">{words('If late, do not run')}</span>
    <Input type="number" min={1} max={60} inputMode="numeric" value={value} onChange={event => onChange(event.target.value)} placeholder={words('60 minutes')} aria-invalid={!!value.trim() && (!Number.isSafeInteger(n) || n < 1 || n > 60)} />
    <span className="block text-xs text-muted-foreground">{words('Leave empty for the usual waiting time. Choose 1 to 60 minutes.')}</span></label>;
}

export const latePart = { name: 'late', Component: Late, parse: (value: string) => Number(value), valid: (value: string) => !value.trim() || (Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 60) } as const;
