'use client';

import { useState } from 'react';
import type { ChatBlock } from '@/lib/chat-runtime';
import { projectWorkView, type ToolCallStep } from '../../../../../../src/kit/chat-action-timeline/index';
import { ContextSourcesCard } from '../ContextSourcesCard';

type ToolBlock = Extract<ChatBlock, { kind: 'tool_use' }>;

export function WorkTimeline({ blocks }: { blocks: readonly ToolBlock[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const steps: ToolCallStep[] = blocks.map((block) => ({
    toolCallId: block.id,
    tool: block.name,
    status: block.status === 'running' ? 'running' : 'done',
    ...(block.summary ? { narration: block.summary } : {}),
    ...(block.browser ? { body: { kind: 'browser' as const, name: block.name, sessionId: block.id, ...(block.browser.url ? { url: block.browser.url } : {}), ...(block.browser.capture ? { screenshotRef: block.browser.capture } : {}) } } : {}),
  }));
  const view = projectWorkView('Work', steps);
  return <section data-elanous-work-timeline="" className="rounded border border-border bg-muted/20 p-2 text-xs">
    <div className="font-semibold">{view.tasksLabel}</div>
    <ol className="mt-1 space-y-2">
      {view.lines.map((line, index) => {
        const block = blocks[index]!;
        return <li key={`${line.id}-${index}`} data-elanous-timeline-line={line.id} data-elanous-tool-name={block.name} data-elanous-tool-status={block.status}>
          <div className="flex items-start gap-2">
            <span aria-hidden="true" className="rounded bg-muted px-1">{line.thumbnail.kind === 'browser' && line.thumbnail.screenshotRef ? <img src={line.thumbnail.screenshotRef} alt="" className="h-10 w-16 object-cover" /> : line.thumbnail.kind === 'step' ? line.thumbnail.tool : line.thumbnail.kind}</span>
            <span className="min-w-0 flex-1">{line.sentence}{line.narration && <span className="block text-muted-foreground">{line.narration}</span>}</span>
            <span>{block.status === 'error' ? 'Error' : block.status === 'running' ? 'Running' : 'Done'}</span>
            {(block.startedAt !== undefined || block.endedAt !== undefined) && <span>{[block.startedAt, block.endedAt].filter((value): value is number => typeof value === 'number').map(value => new Date(value).toLocaleTimeString()).join(' → ')}</span>}
          </div>
          {block.args && Object.keys(block.args).length > 0 && <div><button type="button" aria-expanded={expanded === line.id} onClick={() => setExpanded(expanded === line.id ? null : line.id)}>Details</button>{expanded === line.id && <pre className="overflow-x-auto">{JSON.stringify(block.args, null, 2)}</pre>}</div>}
          <ContextSourcesCard sources={block.sources} />
        </li>;
      })}
    </ol>
  </section>;
}
