'use client';

/** DESIGN-CANVAS-CHECK — what the check found on this page, beside the drawing: press a line to go there, one press repairs it. */
import { useMemo } from 'react';
import { X } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import type { DrawingCheck, DrawingFault, DrawingFaultKind } from '../../../../../src/design/canvas-check';

const KINDS: ReadonlyArray<readonly [DrawingFaultKind, string, string]> = [
  ['covered', 'Under something else', 'under “{is}”'],
  ['overlap', 'Words on words', 'on top of “{is}”'],
  ['off-screen', 'Leaves the screen', '{is} px outside'],
  ['too-long', 'Words do not fit', 'needs {is} px, has {needs}'],
  ['contrast', 'Hard to read', 'contrast {is} : 1, {needs} is needed'],
  ['small-words', 'Letters too small', '{is} px, at least {needs}'],
  ['small-target', 'Too small to press', '{is}, at least {needs}'],
];

export function DrawingCheckPanel({ checks, frames, chosen, onGo, onRepair, onClose }: {
  readonly checks: readonly DrawingCheck[]; readonly frames: readonly { readonly id: string; readonly title: string }[]; readonly chosen?: string;
  readonly onGo: (frame: string, layer: string) => void; readonly onRepair: (faults: readonly DrawingFault[]) => void; readonly onClose: () => void;
}) {
  const t = useWords(), all = useMemo(() => checks.flatMap((c) => c.faults), [checks]);
  const unmeasured = checks.reduce((sum, c) => sum + c.unmeasured, 0), mendable = all.filter((f) => f.fix).length;
  const line = (f: DrawingFault, says: string) => (
    <li key={`${f.kind}-${f.layer}-${f.other ?? ''}`} className={`flex items-center gap-1 rounded-md pr-1 ${chosen === f.layer ? 'bg-accent' : 'hover:bg-accent/50'}`}>
      <button type="button" data-el="design.studio.check.row" data-kind={f.kind} data-layer-id={f.layer} onClick={() => onGo(f.frame, f.layer)} className="min-w-0 flex-1 px-2 py-1 text-left">
        <span className="block truncate">{f.name}</span><span className="block truncate text-xs text-muted-foreground">{t(says, { is: f.is, needs: f.needs ?? '' })}</span></button>
      {f.fix && <button type="button" data-el="design.studio.check.repair" onClick={() => onRepair([f])} className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-accent">{t('Repair')}</button>}
    </li>
  );
  return (
    <section data-el="design.studio.check-panel" aria-label={t('Check')} className="flex max-h-[55%] shrink-0 flex-col border-b border-border">
      <div className="flex items-center gap-2 px-3 py-2"><h2 className="flex-1 text-sm font-semibold">{t('Check')}</h2>
        {mendable > 1 && <button type="button" data-el="design.studio.check.repair-all" onClick={() => onRepair(all)} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-accent">{t('Repair all {n}', { n: mendable })}</button>}
        <button type="button" title={t('Close the check')} aria-label={t('Close the check')} onClick={onClose} className="rounded-md p-1 hover:bg-accent"><X className="h-4 w-4" /></button></div>
      <div role="status" className="min-h-0 space-y-3 overflow-auto px-1 pb-3">
        {all.length === 0 && <p className="px-2 text-muted-foreground">{t('Nothing to repair on this page.')}</p>}
        {checks.filter((c) => c.faults.length).map((c) => (
          <div key={c.frame}>
            {frames.length > 1 && <h3 className="truncate px-2 pb-1 text-xs font-semibold">{frames.find((f) => f.id === c.frame)?.title}</h3>}
            {KINDS.map(([kind, label, says]) => {
              const some = c.faults.filter((f) => f.kind === kind);
              return some.length > 0 && <div key={kind} className="pb-1"><h4 className="px-2 text-xs text-amber-700 dark:text-amber-400">{t(label)} · {some.length}</h4><ul>{some.map((f) => line(f, says))}</ul></div>;
            })}
          </div>
        ))}
        {unmeasured > 0 && <p className="px-2 text-xs text-muted-foreground">{t('{n} words lie on a picture and were not measured.', { n: unmeasured })}</p>}
      </div>
    </section>
  );
}
