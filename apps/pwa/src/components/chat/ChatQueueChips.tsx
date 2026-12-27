import type { ChatMessage } from '@/lib/chat-message-types';
import type { ChatQueueEntry } from '@/lib/chat-queue';
import { useWords } from '@/lib/screen-words';
import { TOOL_FAILURE_WORDS } from '../../../../../src/acp/tool-outcome';

export function ChatQueueChips({ queue, onRemove, onClear, messages = [], turn = null, open = false, onToggle }: {
  messages?: readonly ChatMessage[];
  queue: readonly ChatQueueEntry[];
  onRemove: (id: number) => void;
  onClear: () => void;
  /** An answer is being written. */
  turn?: { onStop: () => void } | null;
  /** The list of what waits is shown above the row. */
  open?: boolean;
  onToggle?: () => void;
}) {
  const t = useWords();
  const work = messages.flatMap(message => (message.blocks ?? []).flatMap(block =>
    block.kind === 'tool_use' ? [{ ...block, key: `${message.id}:${block.id}` }] : []));
  const stateOf = (item: (typeof work)[number]) => item.status === 'error' ? t(TOOL_FAILURE_WORDS[item.failure ?? 'failed']) : t(item.status === 'running' ? 'Running' : 'Done');
  if (queue.length === 0 && work.length === 0 && !turn) return null;
  return (
    <>
    {/* CHAT-INPUT-ALWAYS-IN-VIEW — one line however long the conversation is; opened, it scrolls and gives way to the message box. */}
    {work.length > 0 && <details aria-label={t('Chat work')} className="max-h-32 min-h-0 shrink overflow-y-auto border-t border-border px-3 py-1 text-xs">
      <summary className="cursor-pointer truncate">{t('Chat work')} · {work.length} · {work.at(-1)!.name || t('Tool')} · {stateOf(work.at(-1)!)}</summary>
      <ul>{work.map(item => <li key={item.key}>
        <span>{item.name || t('Tool')} · {stateOf(item)}</span>
        {item.summary && <span> · {item.summary}</span>}
      </li>)}</ul>
    </details>}
    {/* One row while an answer is written: the state, what waits, and Stop. The list opens over the conversation, so it takes no height. */}
    {(turn || queue.length > 0) && <div className="relative flex shrink-0 items-center gap-2 border-t border-border bg-background px-3 py-0.5 text-xs" data-elanous-chat-row="">
      {/* The app reads this mark before it restarts for an update: an answer being written is not cut off. */}
      {turn && <span role="status" aria-live="polite" data-elanous-composer-streaming="1" className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
        <span className="truncate">{t('Writing the answer')}</span>
      </span>}
      {queue.length > 0 && <button type="button" onClick={onToggle} aria-expanded={open} data-elanous-action="chat-queue"
        className="shrink-0 rounded-full bg-muted px-2.5 py-1 hover:bg-accent aria-expanded:bg-primary aria-expanded:text-primary-foreground">{t('Up next {count}', { count: queue.length })}</button>}
      {turn && <button type="button" onClick={turn.onStop} className="ml-auto shrink-0 rounded border border-border bg-background px-2 py-1 hover:bg-muted"
        data-elanous-action="chat-stop" title={t('Stop the running turn (Esc)')}>{t('Stop')}</button>}
      {open && queue.length > 0 && <section aria-label={t('What is sent next')} className="absolute inset-x-3 bottom-full z-20 mb-1 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover p-2 shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">{t('What is sent next')}</h2>
          {queue.length > 1 && <button type="button" onClick={onClear} className="rounded px-2 py-1 text-muted-foreground hover:bg-muted">{t('Remove all')}</button>}
        </div>
        <ol>{queue.map((entry, index) => <li key={entry.id} className="flex items-start gap-2 py-0.5">
          <span className="min-w-0 grow whitespace-pre-wrap break-words py-1">{index + 1}. {entry.text}</span>
          <button type="button" onClick={() => onRemove(entry.id)} aria-label={t('Remove {number}', { number: index + 1 })} className="shrink-0 rounded px-2 py-1 hover:bg-muted">{t('Remove')}</button>
        </li>)}</ol>
      </section>}
    </div>}
    </>
  );
}
