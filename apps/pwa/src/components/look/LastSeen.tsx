'use client';

import { useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';

/** This is the painted output of the video track, never a new capture. */
export function LastSeen({ frame }: { frame: { readonly src: string; readonly at: number } | null | undefined }) {
  const t = useWords();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!frame) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000); // wait-reason: update the age of the last picture on screen
    return () => clearInterval(timer);
  }, [frame]);
  if (!frame) return <p data-el="live.last-none" className="text-xs text-muted-foreground">{t('No picture has been sent.')}</p>;
  const seconds = Math.max(0, Math.floor((now - frame.at) / 1000));
  return <figure data-el="live.last-frame" className="flex flex-col gap-1">
    <img src={frame.src} alt={t('Last picture sent')} className="max-h-24 max-w-40 rounded-md object-contain" />
    <figcaption className="text-xs text-muted-foreground">{t('Sent {seconds} seconds ago').replace('{seconds}', String(seconds))}</figcaption>
  </figure>;
}
