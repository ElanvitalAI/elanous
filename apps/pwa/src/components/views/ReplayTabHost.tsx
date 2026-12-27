'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { OutputCard } from '@/lib/output-card';
import { viewTabKey } from '../../../../../src/domains/view-contract';
import { GraphRunTabPanel } from './GraphRunView';

type Selection = { owner: object; card: OutputCard; focus: () => void };
type ReplayHost = {
  open: (owner: object, card: OutputCard, focus: () => void) => void;
  discard: (owner: object, key: string) => void;
};
const ReplayContext = createContext<ReplayHost | null>(null);
export const useReplayTabHost = () => useContext(ReplayContext);

/** One view@1 tab host for all output cards in this chat. */
export function ReplayTabHost({ children }: { children: ReactNode }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const open = useCallback((owner: object, card: OutputCard, focus: () => void) => setSelection({ owner, card, focus }), []);
  const discard = useCallback((owner: object, key: string) => setSelection(current => {
    if (!current || current.owner !== owner) return current;
    return viewTabKey({ view: 'rtcu-replay', params: { ...current.card.ref } }) === key ? null : current;
  }), []);
  const value = useMemo(() => ({ open, discard }), [open, discard]);
  const close = () => { const focus = selection?.focus; setSelection(null); focus?.(); };
  const request = selection ? { view: 'rtcu-replay' as const, params: { ...selection.card.ref } } : null;
  return <ReplayContext.Provider value={value}>
    <div className="flex h-full min-h-0 flex-col">
      {selection && <GraphRunTabPanel requests={[request]} resolveRun={() => null} resolveReplay={() => selection.card} onCloseReplay={close} />}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  </ReplayContext.Provider>;
}
