'use client';

// CHAT-OPENS-EVERY-SCREEN — what the chat just opened, where, and a Close button. One card per feature opened in an answer.
import { useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { LOSS_WORDS, type FeatureLoss } from '../../../../../../src/maturity/desktop-features';
import { closeFeatureFromCard, type FeatureCardData } from '@/lib/feature-card';

const WHERE = { 'beside-chat': 'Beside the chat', 'side-panel': 'Side panel', 'own-window': 'Its own window' } as const;

export function FeatureCard({ card }: { card: FeatureCardData }) {
  const t = useWords();
  const [note, setNote] = useState<{ text: string; ask?: boolean } | null>(null);
  const [closed, setClosed] = useState(false);
  const close = async (confirm: boolean) => {
    const answer = await closeFeatureFromCard(window, card, confirm);
    if (answer === null) return;
    if (answer.ok) { setClosed(true); setNote(null); return; }
    if (answer.code === 'not-open') { setClosed(true); return; }
    setNote({ text: typeof answer.loss === 'string' && answer.loss in LOSS_WORDS ? t(LOSS_WORDS[answer.loss as FeatureLoss]) : answer.message, ask: answer.code === 'needs-confirm' });
  };
  return (
    <div data-elanous-feature-card={card.feature} className="my-2 flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
      <span className="font-medium">{t(card.label)}{card.count > 1 ? ` × ${card.count}` : ''}</span>
      {closed ? <span className="text-muted-foreground">{t('Closed')}</span>
        : card.where && <span className="text-muted-foreground">{t(WHERE[card.where])}</span>}
      <span className="flex-1" />
      {note && <span role="alert" className="text-muted-foreground">{note.text}</span>}
      {!closed && (note?.ask
        ? <button type="button" className="rounded-md border border-border px-2 py-0.5 text-xs text-destructive hover:bg-muted" onClick={() => void close(true)}>{t('Close anyway')}</button>
        : <button type="button" className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted" onClick={() => void close(false)}>{t('Close')}</button>)}
    </div>
  );
}
