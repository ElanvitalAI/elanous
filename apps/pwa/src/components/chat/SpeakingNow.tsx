'use client';
// SPOKEN-SHORT-ANSWERS — one quiet line above the box while the computer speaks; nothing at any other time.
import { Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { stopSpeaking, useSpeaking } from '@/voice/spoken-answers';

export function SpeakingNow() {
  const t = useWords();
  if (!useSpeaking()) return null;
  return (
    <div data-elanous-speaking className="mx-4 mb-2 flex items-center gap-2 text-xs text-muted-foreground">
      <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{t('Answering aloud')}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => stopSpeaking('button')}>{t('Stop the voice')}</Button>
    </div>
  );
}
