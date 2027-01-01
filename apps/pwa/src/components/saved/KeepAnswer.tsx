'use client';

// SAVED-THINGS — «갈무리» under a finished answer of the chat.
import { Bookmark } from 'lucide-react';
import { surfaceForwards } from '@/lib/daemon-config';
import { SAVE_EVENT, type SaveDetail } from '@/lib/saved-client';
import { useWords } from '@/lib/screen-words';

export function KeepAnswer({ text }: { text: string }) {
  const words = useWords();
  if (!text.trim() || !surfaceForwards('/v1/scraps')) return null;
  return <button type="button" data-el="chat.keep-answer" title={words('Keep this answer in Saved')} aria-label={words('Keep this answer in Saved')}
    onClick={() => window.dispatchEvent(new CustomEvent<SaveDetail>(SAVE_EVENT, { cancelable: true, detail: { text, door: 'chat' } }))}
    className="-ml-1.5 mt-1 inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-sm:h-11">
    <Bookmark className="size-4" strokeWidth={1.75} aria-hidden />{words('Keep in Saved')}
  </button>;
}
