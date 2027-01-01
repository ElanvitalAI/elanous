import { runAcpForeignTurnObserver } from '../../../../apps/pwa/src/lib/chat-runtime';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64096-PROOF',
  title: 'Independent debates finish without replacing each other',
  async run(ctx) {
    const listeners = new Set<(frame: unknown) => void>();
    const acp = { on: (_kind: string, fn: (frame: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    let blocks: any[] = [];
    const dispose = runAcpForeignTurnObserver(acp as never, 'proof', { onPlaceholder: () => 'one', onPartialBlocks: (_id, next) => { blocks = next; } });
    const emit = (update: object) => listeners.forEach(fn => fn({ params: { sessionId: 'proof', update } }));
    try {
      for (const id of ['a', 'b']) emit({ sessionUpdate: 'tool_call', toolCallId: id, title: 'work_together', rawInput: { way: 'group-chat' } });
      const running = blocks.filter(block => block.kind === 'together');
      if (running.length !== 2 || running.some(block => !block.card.running)) return simWorldFailure(`Expected two running cards, observed ${JSON.stringify(running)}`);
      const output = (answer: string) => ({ together: { answer, open: 'Still open', members: [{ name: 'Mina', role: 'Chair', status: 'done', words: 'Reason' }] } });
      for (const [id, answer] of [['a', 'First'], ['b', 'Second'], ['a', 'First']]) emit({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: output(answer!) });
      const finished = blocks.filter(block => block.kind === 'together');
      if (finished.length !== 2 || finished[0]?.card.answer !== 'First' || finished[1]?.card.answer !== 'Second' || finished.some(block => block.card.running || block.card.open !== 'Still open')) return simWorldFailure(`Expected two distinct completed cards, observed ${JSON.stringify(finished)}`);
      ctx.recorder.event('debates.finished', { count: finished.length });
      return { ok: true };
    } finally { dispose(); }
  },
}];
