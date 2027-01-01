'use client';

import { useWords } from '@/lib/screen-words';

export type DocState = 'draft' | 'review' | 'approved';
const WORDS = { draft: 'Document draft', review: 'Document in review', approved: 'Document approved' } as const;

/** The state of a document, as one small word. With `onPick` the word opens the menu of states when it is pressed. */
export function StateChip({ status, path, onPick }: { readonly status: DocState | null; readonly path?: string; readonly onPick?: (status: DocState) => void }) {
  const t = useWords();
  const word = <span data-el="design.docs.state" className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{t(status ? WORDS[status] : 'Document state unknown')}</span>;
  if (!onPick) return <span className="flex shrink-0 items-center">{word}</span>;
  return (
    <span className="relative flex min-h-11 shrink-0 items-center rounded-md focus-within:ring-2 focus-within:ring-ring sm:min-h-8">
      {word}
      <select aria-label={`${t('Change document state')}: ${path ?? ''}`} value={status ?? ''} className="absolute inset-0 size-full min-h-0 cursor-pointer opacity-0"
        onChange={(event) => { const next = event.target.value; if (next === 'draft' || next === 'review' || next === 'approved') onPick(next); }}>
        {status === null && <option value="">{t('Document state unknown')}</option>}
        {(['draft', 'review', 'approved'] as const).map((one) => <option key={one} value={one}>{t(WORDS[one])}</option>)}
      </select>
    </span>
  );
}
