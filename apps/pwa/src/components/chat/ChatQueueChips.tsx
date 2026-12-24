import type { ChatMessage } from '@/lib/chat-message-types';
import type { ChatQueueEntry } from '@/lib/chat-queue';
import { useWords } from '@/lib/screen-words';
import { TOOL_FAILURE_WORDS } from '../../../../../src/acp/tool-outcome';

export function ChatQueueChips({ queue, onRemove, onClear, messages = [] }: {
  messages?: readonly ChatMessage[];
  queue: readonly ChatQueueEntry[];
  onRemove: (id: number) => void;
  onClear: () => void;
}) {
  const t = useWords();
  const work = messages.flatMap(message => (message.blocks ?? []).flatMap(block =>
    block.kind === 'tool_use' ? [{ ...block, key: `${message.id}:${block.id}` }] : []));
  const stateOf = (item: (typeof work)[number]) => item.status === 'error' ? t(TOOL_FAILURE_WORDS[item.failure ?? 'failed']) : t(item.status === 'running' ? 'Running' : 'Done');
  if (queue.length === 0 && work.length === 0) return null;
  return (
    <>
    {/* CHAT-INPUT-ALWAYS-IN-VIEW — one line however long the conversation is; opened, it scrolls and gives way to the message box. */}
    {work.length > 0 && <details aria-label={t('Chat work')} className="max-h-32 min-h-0 shrink overflow-y-auto border-t border-border px-3 py-1.5 text-xs">
      <summary className="cursor-pointer truncate">{t('Chat work')} · {work.length} · {work.at(-1)!.name || t('Tool')} · {stateOf(work.at(-1)!)}</summary>
      <ul>{work.map(item => <li key={item.key}>
        <span>{item.name || t('Tool')} · {stateOf(item)}</span>
        {item.summary && <span> · {item.summary}</span>}
      </li>)}</ul>
    </details>}
    {queue.length > 0 && <div className="flex max-h-24 min-h-0 shrink flex-wrap items-center gap-1.5 overflow-y-auto border-t border-border bg-background px-3 py-2" aria-label="보낼 차례">
      {queue.map((entry, index) => (
        <span key={entry.id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted px-2 py-1 text-xs">
          <span className="max-w-[160px] truncate" title={entry.text}>{index + 1} · {Array.from(entry.text).slice(0, 20).join('')}</span>
          <button type="button" onClick={() => onRemove(entry.id)} aria-label={`${index + 1}번 지우기`} className="rounded-full px-1 hover:bg-background">×</button>
        </span>
      ))}
      <button type="button" onClick={onClear} className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted">모두 지우기</button>
    </div>}
    </>
  );
}
