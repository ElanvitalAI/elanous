'use client';

// DOCS-EXCALIDRAW-BY-WORDS — the line under a drawing: a person says what to draw, the assistant's steps are put on the open drawing as one undo.
import { ArrowUp, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { useWords } from '@/lib/screen-words';

/** `onSay` answers what to show: the words of the assistant, or why nothing was drawn (`failed` keeps the sentence in the box). */
export function DrawingSayLine({ onSay }: { readonly onSay: (words: string) => Promise<{ readonly said: string; readonly failed?: boolean }> }) {
  const t = useWords();
  const [words, setWords] = useState(''), [busy, setBusy] = useState(false), [said, setSaid] = useState('');
  const send = async (): Promise<void> => {
    const wish = words.trim();
    if (!wish || busy) return;
    setBusy(true); setSaid('');
    const done = await onSay(wish);
    if (!done.failed) setWords('');
    setSaid(done.said); setBusy(false);
  };
  return (
    <form data-el="design.docs.say" onSubmit={(event) => { event.preventDefault(); void send(); }} className="border-t border-border bg-background px-3 py-2">
      {(busy || said) && <p role="status" data-el="design.docs.say.answer" className="mb-2 line-clamp-3 text-[13px] text-muted-foreground">{busy ? t('Drawing. You can go on drawing meanwhile.') : said}</p>}
      <div className="flex items-center gap-2">
        <input data-el="design.docs.say.words" value={words} maxLength={4000} readOnly={busy} onChange={(event) => setWords(event.target.value)} aria-label={t('Say what to draw')}
          onKeyDown={(event) => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault(); }}
          placeholder={t('Say what to draw, for example: two servers behind the load balancer')} className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm max-sm:h-11 max-sm:text-base" />
        <button type="submit" data-el="design.docs.say.send" disabled={busy || !words.trim()} aria-label={t('Draw it')} title={t('Draw it')}
          className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground disabled:opacity-40 max-sm:size-11">
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
        </button>
      </div>
    </form>
  );
}
