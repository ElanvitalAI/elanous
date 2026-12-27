'use client';

import { useState } from 'react';
import { useWords } from '@/lib/screen-words';

export interface ContextRoomNumbers {
  report: { used: number; size: number | null } | null;
  breakdown: ReadonlyArray<{ key: string; tokens: number }>;
  request: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } | null;
}

/**
 * How full the conversation is: one short word beside the message box's tools, and only when the brain said both how much is used and how much
 * there is. The numbers — and what is not known — are behind a press.
 */
export function ContextRoom({ report, breakdown, request }: ContextRoomNumbers) {
  const words = useWords();
  const [open, setOpen] = useState(false);
  if (!report || report.size === null || report.used > report.size) return null;
  const n = (value: number | undefined): string => value?.toLocaleString('en-US') ?? words('unknown');
  const percent = Math.round((report.used / report.size) * 100);
  return <span data-chat-context-room={percent}>
    <button type="button" onClick={() => setOpen((shown) => !shown)} aria-expanded={open} aria-label={words('Chat space {percent}%', { percent })}
      className="min-h-6 whitespace-nowrap rounded px-1.5 text-[11px] @max-[22rem]:px-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
      <span className="@max-[22rem]:hidden">{words('Chat space {percent}%', { percent })}</span><span className="hidden @max-[22rem]:inline">{`${percent}%`}</span>
    </button>
    {open && <span role="note" className="absolute bottom-full left-0 z-20 mb-1 block w-64 max-w-full space-y-1 rounded-md border border-border bg-popover p-2.5 text-xs text-popover-foreground shadow-md">
      <span className="block" data-chat-context-capacity="reported">{words('Context: {used} / {size} tokens used · {remaining}', {
        used: n(report.used), size: n(report.size), remaining: words('Remaining: {remaining} tokens', { remaining: n(report.size - report.used) }),
      })}</span>
      {breakdown.length > 0
        ? <span className="block" data-chat-context-breakdown="reported">{words('Context breakdown: {parts} tokens', { parts: breakdown.map((item) => `${words(item.key)} ${n(item.tokens)}`).join(' · ') })}</span>
        : <span className="block" data-chat-context-breakdown="unknown">{words('Context breakdown: unavailable (not reported by the model)')}</span>}
      {request && <span className="block" data-chat-request-usage="reported">{words('Last request (not a context breakdown): input {input}, output {output}, cache read {cacheRead}, cache write {cacheWrite} tokens', {
        input: n(request.input), output: n(request.output), cacheRead: n(request.cacheRead), cacheWrite: n(request.cacheWrite),
      })}</span>}
    </span>}
  </span>;
}
