'use client';

import { useContext, useRef, useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DecisionCard } from '@/components/decisions/DecisionCard';
import { decide, listOpenDecisions, type OpenDecision } from '@/lib/decisions-api';
import type { InlineDecision } from '@/lib/rich-widgets';

export function InlineDecisionCard({ card }: { card: InlineDecision }) {
  const daemon = useContext(DaemonContext);
  const [busy, setBusy] = useState(false);
  const [recorded, setRecorded] = useState('');
  const [choice, setChoice] = useState<string | null>(null);
  const choosing = useRef(false);
  const decision: OpenDecision = {
    id: card.id ?? card.title,
    title: card.title,
    situation: '',
    options: card.options,
    recommendation: card.recommendation,
    dueAt: card.deadline,
  };
  const choose = async (option: OpenDecision['options'][number]) => {
    if (choosing.current || recorded && !recorded.startsWith('Could not')) return;
    choosing.current = true;
    setBusy(true);
    try {
      // Check the ledger before calling decide: a generated card's id is never evidence that it was raised.
      const known = card.id && daemon ? (await listOpenDecisions(daemon.client)).find(item => item.id === card.id) : undefined;
      if (known && known.options.some(item => item.id === option.id)) {
        await decide(daemon!.client, known.id, option.id);
        setChoice(option.id);
        setRecorded('Recorded in decisions');
      } else {
        setChoice(option.id);
        setRecorded('Recorded in this chat');
      }
    } catch {
      setRecorded('Could not check or record the decision. Try again.');
    } finally {
      choosing.current = false;
      setBusy(false);
    }
  };
  return <div data-elanous-inline-decision="" data-chat-choice={choice ?? undefined}><DecisionCard decision={decision} background={card.background} deadline={card.deadline}
    onChoose={option => { void choose(option); }} busy={busy || !!recorded && !recorded.startsWith('Could not')}
    recorded={recorded} />{card.source && <p className="mt-1 text-xs text-muted-foreground">Source: {card.source}</p>}</div>;
}
