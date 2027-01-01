'use client';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { chatCardLabel, type ChatCard } from '../../../../../src/domains/chat-card';
import { rolloutLines, type RolloutSummary, type OfficeRolloutEntry, type RolloutChoice } from '../../../../../src/domains/office-rollout-card';
export type OfficeRolloutProgressSource = (root: HTMLElement, runHandle: string) => () => void;
export type OfficeRolloutContext = Pick<OfficeRolloutEntry, 'decide'> & {
  progress?: OfficeRolloutProgressSource;
};

/** Bind the authenticated rollout transport when OFFICE-ELANOUS-ROLLOUT supplies it. */
export const OfficeRolloutActions = createContext<OfficeRolloutContext | null>(null);
export const OfficeRolloutProgress = createContext<OfficeRolloutProgressSource | null>(null);

export function OfficeRolloutCard({ card }: { card: ChatCard<RolloutSummary> }) {
  const entry = useContext(OfficeRolloutActions);
  const progressContext = useContext(OfficeRolloutProgress);
  const progressSource = progressContext ?? entry?.progress ?? null;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!runId || !progressRef.current || !progressSource) return;
    return progressSource(progressRef.current, runId);
  }, [runId, progressSource]);

  async function choose(choice: RolloutChoice) {
    if (!entry || busy) return;
    setBusy(true);
    try {
      const result = await entry.decide(card.data.plan, choice);
      setStatus(`${chatCardLabel(`rollout.${result.state}`)}${result.runId ? `: ${result.runId}` : ''}`);
      if (result.state === 'started' && result.runId) setRunId(result.runId);
    } catch { setStatus(chatCardLabel('rollout.failed')); }
  }
  return <article data-elanous-chat-card="office-rollout" className="my-2 rounded-lg border p-3">
    {rolloutLines(card.data).map((line, i) => <p key={i}>{line}</p>)}
    {card.actions.map(a => <button key={a.id} disabled={!entry || busy} onClick={() => void choose(a.id as RolloutChoice)}>{chatCardLabel(a.label)}</button>)}
    {!entry && card.actions.length > 0 && <p>{chatCardLabel('rollout.unavailable')}</p>}
    <p role="status">{status}</p>
    {runId && progressSource
      ? <div ref={progressRef} data-office-rollout-progress={runId} />
      : <p data-office-rollout-empty="">No rollout record yet</p>}
  </article>;
}
