import { createRequire } from 'node:module';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { AcpConnection, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: object) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);
const sample: ChatBlock[] = [
  { kind: 'tool_use', id: 'a', name: 'read', status: 'done' },
  { kind: 'tool_use', id: 'b', name: 'search', status: 'running' },
  { kind: 'tool_use', id: 'c', name: 'write', status: 'done' },
];
function observe(blocks: ChatBlock[]) {
  const html = renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'turn', role: 'assistant', timestamp: 0, text: '', blocks } }));
  return {
    timelines: (html.match(/data-elanous-work-timeline=/g) ?? []).length,
    lines: (html.match(/data-elanous-timeline-line=/g) ?? []).length,
    pills: (html.match(/data-elanous-block-kind="tool_use"/g) ?? []).length,
    statuses: [...html.matchAll(/data-elanous-tool-status="([^"]+)"/g)].map(match => match[1]),
  };
}
function result(ctx: Parameters<SimWorldScenario['run']>[0], actual: ReturnType<typeof observe>, expected: ReturnType<typeof observe>) {
  ctx.recorder.event('chat.timeline.check', { actual, expected });
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true as const } : { ok: false as const, reason: 'chat timeline mismatch', diff: JSON.stringify({ actual, expected }) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'CHAT-TIMELINE-WIRED', title: 'Three consecutive tools become a timeline', async run(ctx) {
    return result(ctx, observe(sample), { timelines: 1, lines: 3, pills: 0, statuses: ['done', 'running', 'done'] });
  } },
  { id: 'CHAT-TIMELINE-SINGLE-PILL', title: 'A single tool remains a pill', async run(ctx) {
    return result(ctx, observe(sample.slice(0, 1)), { timelines: 0, lines: 0, pills: 1, statuses: ['done'] });
  } },
  { id: 'CHAT-TIMELINE-EVENT', title: 'ACP tool events reach the chat timeline', async run(ctx) {
    const { runAcpForeignTurnObserver } = await import('../../../../apps/pwa/src/lib/chat-runtime');
    let onFrame: AcpFrameHandler | undefined;
    const acp = { on: (_kind: string, handler: AcpFrameHandler) => { onFrame = handler; return () => { onFrame = undefined; }; }, onState: () => () => {} };
    let blocks: ChatBlock[] = [];
    const dispose = runAcpForeignTurnObserver(acp as unknown as AcpConnection, 'chat', {
      onPlaceholder: () => 'turn', onPartialBlocks: (_id, updated) => { blocks = updated; }, onFinalize: () => {},
    });
    try {
      const emit = (update: object) => onFrame?.({ kind: 'sessionUpdate', method: 'session/update', params: { sessionId: 'chat', update } });
      for (const [id, title] of [['a', 'read'], ['b', 'search'], ['c', 'write']]) emit({ sessionUpdate: 'tool_call', toolCallId: id, title });
      for (const id of ['a', 'c']) emit({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
      return result(ctx, observe(blocks), { timelines: 1, lines: 3, pills: 0, statuses: ['done', 'running', 'done'] });
    } finally { dispose(); }
  } },
];
