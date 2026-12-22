'use client';
import { createContext, useContext, useState } from 'react';
import { chatCardLabel, type ChatCard } from '../../../../../src/domains/chat-card';
import { rolloutLines, type RolloutSummary, type OfficeRolloutEntry, type RolloutChoice } from '../../../../../src/domains/office-rollout-card';

/** Bind the authenticated rollout transport when OFFICE-ELANOUS-ROLLOUT supplies it. */
export const OfficeRolloutActions = createContext<Pick<OfficeRolloutEntry, 'decide'> | null>(null);
export function OfficeRolloutCard({ card }: { card: ChatCard<RolloutSummary> }) {
  const entry = useContext(OfficeRolloutActions);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  async function choose(choice: RolloutChoice) {
    if (!entry || busy) return;
    setBusy(true);
    try {
      const result = await entry.decide(card.data.plan, choice);
      setStatus(`${chatCardLabel(`rollout.${result.state}`)}${result.runId ? `: ${result.runId}` : ''}`);
    } catch { setStatus(chatCardLabel('rollout.failed')); }
  }
  return <article data-elanous-chat-card="office-rollout" className="my-2 rounded-lg border p-3">
    {rolloutLines(card.data).map((line, i) => <p key={i}>{line}</p>)}
    {card.actions.map(a => <button key={a.id} disabled={!entry || busy} onClick={() => void choose(a.id as RolloutChoice)}>{chatCardLabel(a.label)}</button>)}
    {!entry && card.actions.length > 0 && <p>{chatCardLabel('rollout.unavailable')}</p>}
    <p role="status">{status}</p>
  </article>;
}
