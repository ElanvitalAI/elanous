'use client';

// DESKTOP-PICKER-SUPPLY-HINT — the launchers of a new pane with what each subscription has left. Elanous first and always
// recommended (대표 12-04 10:15); «Most left» on the subscription with the most headroom; a low one names what to use instead.
// Model = src/maturity/desktop-picker-supply.ts. The terminal split picker (#42640) uses this same component once it lands.
import type { PickerSupplyItem } from '../../../../../src/maturity/desktop-picker-supply';

export function PickerSupplyHint({ items, onPick, busy }: { items: readonly PickerSupplyItem[]; onPick: (id: string) => void; busy?: boolean }) {
  return (
    <ul className="space-y-1" aria-label="Open a new pane with" data-elanous-picker-supply>
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" disabled={busy} onClick={() => onPick(item.id)}
            data-elanous-picker-item={item.id} data-low={item.low ? 'true' : 'false'} data-recommended={item.recommended ? 'true' : 'false'} data-most-left={item.mostLeft ? 'true' : 'false'}
            className={`flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50 ${item.recommended ? 'border-primary/50' : 'border-border'}`}>
            <span className="w-28 shrink-0 font-medium">{item.label}</span>
            <span className={`min-w-0 flex-1 truncate text-xs ${item.low ? 'text-destructive' : 'text-muted-foreground'}`}>{item.note}</span>
            {item.percent !== null && (
              <span className="h-1 w-16 shrink-0 overflow-hidden rounded bg-muted" aria-hidden>
                <span className="block h-full rounded" style={{ width: `${item.percent}%`, background: item.low ? 'var(--status-need, var(--destructive))' : 'var(--status-ok, var(--primary))' }} />
              </span>
            )}
            {item.recommended && <span className="shrink-0 rounded bg-primary/15 px-1.5 text-[10px] font-semibold text-primary">Recommended</span>}
            {!item.recommended && item.mostLeft && <span className="shrink-0 rounded border border-border px-1.5 text-[10px] text-muted-foreground">Most left</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
