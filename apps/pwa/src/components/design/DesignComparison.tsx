'use client';

import { useState, type ReactNode } from 'react';
import { useWords, type Words } from '@/lib/screen-words';
import { validateDesignBoard, type DesignBoard } from '../../../../desktop/src/design/design-model';
// the verdict alone — ./ab.ts is a node runner whose import graph is thousands of src files (PWA-SIMKIT-AB-TYPE-LEAK)
import { SIMKIT_AB_VERDICTS, type SimKitAbVerdict } from '../../../../../src/ux-sim/simkit/ab-verdict';
import { designComparisonCard, pickDesignAlternative } from '../workflows/alternatives';
import { WireframeThumb } from './DesignBoardView';

/** Shared two-column layout for selectable design alternatives. */
export function ComparisonGrid({ children, dataEl }: { children: ReactNode; dataEl?: string }) {
  return <div data-el={dataEl} className="grid gap-3 sm:grid-cols-2">{children}</div>;
}

type Measurement = { readonly verdict: SimKitAbVerdict };
const verdicts: readonly Measurement['verdict'][] = SIMKIT_AB_VERDICTS;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readComparison(text: string, base: DesignBoard, t: Words) {
  const input = record(JSON.parse(text));
  const alternatives = input?.alternatives;
  if (!Array.isArray(alternatives) || alternatives.length !== 2) throw new Error(t('A and B designs are required.'));
  const drafts = ['A', 'B'].map((label) => {
    const matches = alternatives.filter((item) => record(item)?.label === label);
    if (matches.length !== 1) throw new Error(t('Exactly one design each for A and B is required.'));
    const raw = record(matches[0].design);
    const result = validateDesignBoard(raw);
    if (!result.ok) throw new Error(`${label} · ${result.errors.join(' · ')}`);
    if (result.board.id !== base.id || result.board.projectId !== base.projectId) {
      throw new Error(`${label} · ${t('The current board and project must match.')}`);
    }
    if (raw && 'revision' in raw && (!('revision' in base) || raw.revision !== base.revision)) {
      throw new Error(`${label} · ${t('Load designs matching the current board version.')}`);
    }
    return { label, design: result.board };
  });
  const verdict = record(input?.receipt)?.verdict as Measurement['verdict'];
  return designComparisonCard(drafts, verdicts.includes(verdict) ? { verdict } : null);
}

interface DesignComparisonProps {
  board: DesignBoard;
  busy: boolean;
  onChoose: (draft: DesignBoard) => Promise<void>;
  onEvidence?: (board: DesignBoard, badge: string | null) => void;
}

export function DesignComparison({ board, busy, onChoose, onEvidence }: DesignComparisonProps) {
  const t = useWords();
  const [comparison, setComparison] = useState<{ base: DesignBoard; card: ReturnType<typeof readComparison> }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const card = comparison?.base === board ? comparison.card : undefined;

  async function open(file: File) {
    setLoading(true);
    setError('');
    setSaved('');
    setComparison(undefined);
    onEvidence?.(board, null);
    try {
      const card = readComparison(await file.text(), board, t);
      setComparison({ base: board, card });
      onEvidence?.(board, card.badge === '미측정' ? null : card.badge);
    } catch (cause) {
      setError(cause instanceof SyntaxError ? t('Load a valid JSON file.') : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }

  async function choose(label: string) {
    if (busy || loading || !card) return;
    setError('');
    try {
      await onChoose(pickDesignAlternative(card.alternatives, label));
      setComparison(undefined);
      setSaved(t('Saved design {label}.', { label }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <section aria-label={t('Compare designs')} className="space-y-3 rounded-lg border p-4">
      <label className="block text-sm font-medium">
        {t('Load a design comparison file')}
        <input type="file" accept=".json,application/json" disabled={busy || loading}
          data-el="design.compare.import" aria-describedby="design-compare-format" className="mt-1 block text-sm"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file && !busy && !loading) void open(file);
          }} />
      </label>
      <p id="design-compare-format" className="text-xs text-muted-foreground">
        {t('Put A and B boards in the alternatives array with label and design in JSON. A SimKit receipt is optional.')}
      </p>
      {card && (
        <div data-el="design.compare.card" className="space-y-3">
          <p data-el="design.compare.badge" className="text-sm" aria-live="polite">SimKit · {card.badge === '미측정' ? t('Not measured') : card.badge}</p>
          <ComparisonGrid>
            {card.alternatives.map(({ label, design }) => (
              <article key={label} className="min-w-0 space-y-3 rounded-lg border bg-card p-3">
                <h3 className="break-words font-medium">{label} · {design.title}</h3>
                <ul className="flex gap-2 overflow-x-auto pb-2">
                  {design.frames.map((frame) => (
                    <li key={frame.id} className="flex min-h-40 w-32 shrink-0 flex-col gap-2 rounded border p-2">
                      <span className="break-words text-xs">{frame.title}</span>
                      <WireframeThumb board={design} frame={frame} />
                    </li>
                  ))}
                </ul>
                <button type="button" data-el={`design.compare.pick.${label}`} disabled={busy || loading}
                  onClick={() => void choose(label)} className="rounded border px-3 py-1 text-sm disabled:opacity-50">
                  {t('Save design {label}', { label })}
                </button>
              </article>
            ))}
          </ComparisonGrid>
        </div>
      )}
      {comparison && !card && <p role="status" className="text-sm">{t('The board changed. Load the design file again.')}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm">{saved}</p>}
    </section>
  );
}
