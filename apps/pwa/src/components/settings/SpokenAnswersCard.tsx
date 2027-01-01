'use client';
// SPOKEN-SHORT-ANSWERS — the one switch.
import { useWords } from '@/lib/screen-words';
import { setSpokenOn, useSpokenOn } from '@/voice/spoken-answers';
import { SettingsCard } from './SettingsCard';

export function SpokenAnswersCard() {
  const t = useWords(), on = useSpokenOn();
  return (
    <SettingsCard data-testid="spoken-answers-card" title={t('Spoken answers')}
      lead={t('When you speak to the chat, it answers aloud in one or two short sentences. The whole answer stays on the screen. Typed messages are never read out.')}>
      <label className="flex min-h-8 items-center justify-between gap-3 text-sm max-md:min-h-12">
        <span>{t('Answer aloud when I speak')}</span>
        <input type="checkbox" checked={on} onChange={(event) => setSpokenOn(event.target.checked)} className="h-4 w-4 accent-primary" data-testid="spoken-answers-switch" />
      </label>
      <p className="text-xs text-muted-foreground">{t('It uses the voice of this computer and costs nothing. Longer work that ends in your quiet hours makes no sound.')}</p>
    </SettingsCard>
  );
}
