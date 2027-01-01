'use client';

// DESKTOP-PICKER-SUPPLY-HINT — the launchers of a new pane with what each subscription has left. Elanous first and always
// recommended (대표 12-04 10:15); «Most left» on the subscription with the most headroom; a low one names what to use instead.
// Model = src/maturity/desktop-picker-supply.ts. The terminal split picker (#42640) uses this same component once it lands.
import type { PickerChoice, PickerSupplyItem } from '../../../../../src/maturity/desktop-picker-supply';
import { LauncherIcon } from '@/components/terminal/LauncherIcon';
import { useWords } from '@/lib/screen-words';
import { terminalLaunchers } from '@/lib/terminal-pane-tree';

type Item = PickerSupplyItem & Partial<Pick<PickerChoice, 'key' | 'installed' | 'signedIn' | 'fix'>>;

/** DESKTOP-SPLIT-AGENT-PICK — a not-installed launcher is greyed with its install line; a signed-out one says it opens on its sign-in. */
export function PickerSupplyHint({ items, onPick, busy }: { items: readonly Item[]; onPick: (id: string) => void; busy?: boolean }) {
  const t = useWords();
  return (
    <ul className="space-y-1" aria-label={t('Open a new pane with')} data-elanous-picker-supply>
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" disabled={busy || item.installed === false} onClick={() => onPick(item.id)} title={item.fix ?? undefined}
            data-elanous-picker-item={item.id} data-installed={item.installed === false ? 'false' : 'true'} data-signed-in={item.signedIn === false ? 'false' : item.signedIn === true ? 'true' : 'unknown'} data-low={item.low ? 'true' : 'false'} data-recommended={item.recommended ? 'true' : 'false'} data-most-left={item.mostLeft ? 'true' : 'false'}
            className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50 ${item.recommended ? 'border-primary/50' : 'border-border'}`}>
            {item.key && <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">{item.key}</kbd>}
            <LauncherIcon name={terminalLaunchers().launchers.find((l) => l.id === item.id)?.icon} />
            <span className="w-28 shrink-0 font-medium">{item.label}</span>
            <span className={`min-w-0 flex-1 truncate text-xs ${item.fix ? 'text-amber-600' : item.low ? 'text-destructive' : 'text-muted-foreground'}`} data-elanous-picker-fix={item.fix ? 'true' : undefined}>{item.fix ?? item.note}</span>
            {item.percent !== null && (
              <span className="h-1 w-16 shrink-0 overflow-hidden rounded bg-muted" aria-hidden>
                <span className="block h-full rounded" style={{ width: `${item.percent}%`, background: item.low ? 'var(--status-need, var(--destructive))' : 'var(--status-ok, var(--primary))' }} />
              </span>
            )}
            {item.recommended && <span className="shrink-0 rounded bg-primary/15 px-1.5 text-[11px] font-semibold text-primary">{t('Recommended')}</span>}
            {!item.recommended && item.mostLeft && <span className="shrink-0 rounded border border-border px-1.5 text-[11px] text-muted-foreground">{t('Most left')}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
