'use client';

import { useEffect, useState } from 'react';
import { HEARD_MS, heardRemainingMs } from '@/lib/live-eyes/heard';
import { useWords } from '@/lib/screen-words';

/** Time remaining until the existing job deadline, not a separate start timer. */
export function HeardSentence({ sentence, startsAt, onShown }: { sentence: string; startsAt?: number; onShown(sentence: string): void }) {
  const t = useWords();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (startsAt === undefined) onShown(sentence); }, [onShown, sentence, startsAt]);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 50); // wait-reason: keep the visible countdown aligned with the existing start deadline
    return () => clearInterval(timer);
  }, [startsAt]);
  return <progress data-el="live.job-countdown" aria-label={t('It starts in two seconds.')} className="h-1 w-full accent-primary" max={HEARD_MS} value={heardRemainingMs(startsAt, now)} />;
}
