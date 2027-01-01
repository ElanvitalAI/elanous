// Partial CHAT-WORK-BEHIND evidence: ACP progress must not turn a running tool into a failure.
import assert from 'node:assert/strict';
import { renderChatWork } from '../../../../apps/pwa/src/lib/chat-work-scene';
import { runAcpForeignTurnObserver } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { AcpConnection, AcpFrame, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-message-types';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-WORK-BEHIND',
  title: 'Chat tool progress preserves its running state',
  async run(ctx) {
    const handlers = new Set<AcpFrameHandler>();
    const acp: AcpConnection = {
      send: async () => null, on: (kind, handler) => {
        if (kind === 'sessionUpdate') handlers.add(handler);
        return () => { handlers.delete(handler); };
      },
      onAny: () => () => {}, onRequest: () => () => {}, onState: () => () => {},
      state: 'OPEN', close: () => {}, readyState: 1, ready: Promise.resolve('chat'),
    };
    let blocks: ChatBlock[] = [];
    const dispose = runAcpForeignTurnObserver(acp, 'chat', {
      onPlaceholder: () => 'answer', onPartialBlocks: (_id, value) => { blocks = value; },
    });
    const emit = (update: Record<string, unknown>) => {
      const frame: AcpFrame = { kind: 'sessionUpdate', method: 'session/update', params: { sessionId: 'chat', update } };
      handlers.forEach(handler => handler(frame));
    };
    try {
      emit({ sessionUpdate: 'tool_call', toolCallId: 'helper', title: 'Agent' });
      emit({ sessionUpdate: 'tool_call', toolCallId: 'command', title: 'Bash' });
      emit({ sessionUpdate: 'tool_call_update', toolCallId: 'helper', status: 'in_progress', title: 'Working' });
      assert.deepEqual(blocks.map(b => b.kind === 'tool_use' ? [b.id, b.status] : null), [['helper', 'running'], ['command', 'running']]);
      const render = () => renderChatWork(blocks);
      assert.match(render(), /Agent.*Running/);
      assert.match(render(), /Bash.*Running/);
      emit({ sessionUpdate: 'tool_call_update', toolCallId: 'helper', status: 'failed', title: 'Failed' });
      assert.deepEqual(blocks.map(b => b.kind === 'tool_use' ? [b.id, b.status] : null), [['helper', 'error'], ['command', 'running']]);
      assert.match(render(), /Agent.*Failed.*It did not work/);
      // A third kind of work must not replace either of the earlier tool rows.
      emit({ sessionUpdate: 'tool_call', toolCallId: 'mission', title: 'Mission' });
      assert.deepEqual(blocks.map(b => b.kind === 'tool_use' ? [b.id, b.status] : null), [['helper', 'error'], ['command', 'running'], ['mission', 'running']], 'expected helper, command and mission states together');
      const threeRows = render();
      assert.match(threeRows, /Agent.*Failed.*Bash.*Running.*Mission.*Running/, `expected Agent Failed, Bash Running, Mission Running in one list; observed ${threeRows}`);
      ctx.recorder.event('chat.tool-progress', { observed: 'running then error; sibling running' });
      return { ok: true };
    } finally { dispose(); }
  },
}];
