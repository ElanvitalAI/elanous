'use client';

// COPILOT-ABSORB ③ — the ONE checklist on screen: the captain tile of the Elan stage and the Work board's Review column show
// the organ's checks with this component, from the one contract `StageCheckItem` (src/work-canvas/elan-stage.ts · the same
// items the stage's canvas «checks» sweep draws). A check lights up green the moment a round passes it; ○ = not checked yet ·
// ✗ = failed (its reason under it). Product text is English.
import type { StageCheckItem } from '../../../../../src/work-canvas/elan-stage';

/** Pure: «n of m checks pass» — the count line both surfaces show. */
export function checkCount(items: readonly Pick<StageCheckItem, 'ok'>[]): { done: number; total: number } {
  return { done: items.filter((c) => c.ok === true).length, total: items.length };
}

export function CheckList({ items, compact = false, surface }: { items: readonly StageCheckItem[]; compact?: boolean; surface: 'stage' | 'work' }) {
  if (!items.length) return null;
  const { done, total } = checkCount(items);
  return (
    <section aria-label="Checks" data-elanous-checklist={surface} data-checks-done={done} data-checks-total={total} className={compact ? 'px-2.5 py-1' : 'rounded-lg bg-card px-2.5 py-2'}>
      <p className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-semibold uppercase tracking-wide">Checks</span>
        <span className="tabular-nums">{done} of {total} pass</span>
      </p>
      <ul className="space-y-0.5 text-xs">
        {items.map((c) => (
          <li key={c.id ?? c.label} className="flex gap-1.5" data-elanous-check={c.ok === null ? 'open' : c.ok ? 'pass' : 'fail'}>
            <span className="sr-only">{c.ok === null ? 'Not checked yet: ' : c.ok ? 'Passed: ' : 'Failed: '}</span>
            <span aria-hidden className="w-3.5 shrink-0 transition-colors" style={{ color: c.ok === false ? 'var(--status-need)' : c.ok ? 'var(--status-ok)' : undefined }}>{c.ok === null ? '○' : c.ok ? '✓' : '✗'}</span>
            <span className={`min-w-0 flex-1 ${compact ? 'truncate' : ''} ${c.ok ? 'text-foreground' : 'text-muted-foreground'}`} title={c.label}>
              {c.label}
              {c.ok === false && c.detail && <span className={`block text-[11px] text-muted-foreground ${compact ? 'truncate' : ''}`} title={c.detail} data-elanous-check-reason>{c.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
