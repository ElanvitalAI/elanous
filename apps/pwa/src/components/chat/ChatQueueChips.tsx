import type { ChatQueueEntry } from '@/lib/chat-queue';
import { useWords } from '@/lib/screen-words';

/** A message that waited when the person pressed Stop. It goes only when they press «Send». */
export interface HeldLine { key: string; text: string; onSend: () => void; onRemove: () => void }

export function ChatQueueChips({ queue, held = [], onRemove, onClear, turn = null, open = false, onToggle }: {
  queue: readonly ChatQueueEntry[];
  held?: readonly HeldLine[];
  onRemove: (id: number) => void;
  onClear: () => void;
  /** An answer is being written. Without `onStop` a question waits, and its card has the one Stop. */
  turn?: { onStop?: () => void } | null;
  /** The list of what waits is shown above the row. */
  open?: boolean;
  onToggle?: () => void;
}) {
  const t = useWords();
  const all = queue.length + held.length;
  if (all === 0 && !turn) return null;
  const row = all > 0 || !!turn?.onStop;
  const title = queue.length > 0 ? t('What is sent next') : t('Not sent yet');
  return (
    <>
    {/* One row while an answer is written: what waits, and Stop (what is being done stands at the end of the talk). The list opens over the conversation, so it takes no height. */}
    {/* The app reads this mark before it restarts for an update: an answer being written is not cut off. */}
    {turn && !row && <span data-elanous-composer-streaming="1" hidden />}
    {row && <div className="relative flex shrink-0 items-center gap-2 border-t border-border bg-background px-3 py-0.5 text-xs" data-elanous-chat-row="">
      {turn && <span data-elanous-composer-streaming="1" hidden />}
      {all > 0 && <button type="button" onClick={onToggle} aria-expanded={open} data-elanous-action="chat-queue"
        className="shrink-0 rounded-full bg-muted px-2.5 py-1 hover:bg-accent aria-expanded:bg-primary aria-expanded:text-primary-foreground">{queue.length > 0 ? t('Up next {count}', { count: queue.length }) : t('Not sent {count}', { count: held.length })}</button>}
      {turn?.onStop && <button type="button" onClick={turn.onStop} className="ml-auto shrink-0 rounded border border-border bg-background px-2 py-1 hover:bg-muted"
        data-elanous-action="chat-stop" title={t('Stop the running turn (Esc)')}>{t('Stop')}</button>}
      {open && all > 0 && <section aria-label={title} className="absolute inset-x-3 bottom-full z-20 mb-1 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover p-2 shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">{title}</h2>
          {all > 1 && <button type="button" onClick={onClear} className="rounded px-2 py-1 text-muted-foreground hover:bg-muted">{t('Remove all')}</button>}
        </div>
        <ol>{queue.map((entry, index) => <li key={entry.id} className="flex items-start gap-2 py-0.5">
          <span className="min-w-0 grow whitespace-pre-wrap break-words py-1">{index + 1}. {entry.text}</span>
          <button type="button" onClick={() => onRemove(entry.id)} aria-label={t('Remove {number}', { number: index + 1 })} className="shrink-0 rounded px-2 py-1 hover:bg-muted">{t('Remove')}</button>
        </li>)}</ol>
        {queue.length > 0 && held.length > 0 && <h2 className="pt-1 font-semibold">{t('Not sent yet')}</h2>}
        {held.length > 0 && <ol data-elanous-held="">{held.map((entry, index) => <li key={entry.key} className="flex flex-wrap items-start justify-end gap-x-1 py-0.5">
          {/* Beside a terminal the two buttons go under the words, so that the words keep the width. */}
          <span className="min-w-0 grow basis-40 whitespace-pre-wrap break-words py-1">{index + 1}. {entry.text}</span>
          <button type="button" onClick={entry.onSend} aria-label={t('Send {number}', { number: index + 1 })} className="shrink-0 rounded px-2 py-1 font-medium hover:bg-muted">{t('Send')}</button>
          <button type="button" onClick={entry.onRemove} aria-label={t('Remove unsent {number}', { number: index + 1 })} className="shrink-0 rounded px-2 py-1 hover:bg-muted">{t('Remove')}</button>
        </li>)}</ol>}
      </section>}
    </div>}
    </>
  );
}
