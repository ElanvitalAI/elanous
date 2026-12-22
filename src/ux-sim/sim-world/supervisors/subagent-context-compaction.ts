// Done-when: five real tool-loop compactions preserve the task checkpoint and bounded canonical history.
// Edges: an oversized checkpoint cannot replace state; a truncated result is recovered verbatim by handle.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { CONTEXT_TOOL } from '../../../agent/context.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const saved = { plan: 'Implement a.ts and b.ts, then run tests.', decisions: 'Keep the public API.',
  openFiles: 'a.ts, b.ts', tests: 'FAIL: b.test.ts; rerun after b.ts edit.' };
const readState = (messages: LLMMessage[]) => {
  const message = messages.find(m => typeof m.content === 'string' && m.content.startsWith('[subagent checkpoint]\n'));
  return message ? JSON.parse(String(message.content).split('\n').slice(1).join('\n')) : null;
};
const results = (messages: LLMMessage[]) => messages.flatMap(m => typeof m.content === 'string' ? [] :
  m.content.flatMap(b => b.type === 'tool_result' && typeof b.content === 'string' ? [b.content] : []));

export const simWorldScenarios: readonly SimWorldScenario[] = ['long-make', 'oversized-state', 'output-recovery', 'abort-after-compact'].map(mode => ({
  id: mode === 'long-make' ? 'GOAL-SUBAGENT-CONTEXT-COMPACTION-PROOF' : `SUBAGENT-CONTEXT-${mode.toUpperCase()}`,
  title: `Subagent context: ${mode} through the live registry and tool loop`,
  async run(ctx) {
    let call = 0, rounds = 0, stateSeen = 0, rejected = false, recovered = false;
    let handle: string | undefined;
    const original = 'BEGIN test failure\n' + 'synthetic output '.repeat(2500) + '\nEND failure details';
    const root = join(ctx.universeRoot, 'work');
    mkdirSync(root, { recursive: true });
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true,
      async *chat() { /* tool path only */ },
      async *streamChat(messages) {
        const tool = (name: string, args: Record<string, unknown>): LLMStreamEvent =>
          ({ type: 'tool_call', id: `call-${call++}`, name, args });
        if (call === 0) { yield tool(CONTEXT_TOOL, saved); return; }
        const state = readState(messages);
        if (!state || Object.keys(saved).some(key => state[key] !== saved[key as keyof typeof saved])) {
          throw new Error('Checkpoint state lost or replaced');
        }
        stateSeen = Math.max(stateSeen, state.compactions);
        if (mode === 'oversized-state' && call === 1) {
          yield tool(CONTEXT_TOOL, { ...saved, tests: 'x'.repeat(20000) }); return;
        }
        if (mode === 'oversized-state' && call === 2) rejected = results(messages).some(r => r.includes('previous checkpoint retained'));
        if (mode === 'output-recovery' && call === 1) { yield tool('Make', { output: true }); return; }
        if (mode === 'output-recovery' && call === 2) {
          handle = results(messages).join('\n').match(/handle=(output-[\w-]+)/)?.[1];
          if (!handle || results(messages).some(r => r.includes(original))) throw new Error('Output was not spilled with a handle');
          yield tool(CONTEXT_TOOL, { handle, offset: original.length - 50, limit: 50 }); return;
        }
        if (mode === 'output-recovery' && call === 3) recovered = results(messages).some(r => {
          try { const value = JSON.parse(r); return value.ok && value.content === original.slice(-50) && value.done; } catch { return false; }
        });
        if (rounds++ < 5) {
          yield { type: 'text', delta: 'Synthetic implementation observation. '.repeat(4500) };
          yield tool('Make', { file: rounds % 2 ? 'a.ts' : 'b.ts' }); return;
        }
        if (mode === 'abort-after-compact') throw new Error('Synthetic provider loss after fifth compaction');
        yield { type: 'text', delta: 'Both files implemented; b.test.ts remains failing as recorded.' };
      },
    };
    const { task, events } = new AgentRegistry().spawn({
      definition: { name: 'implementer', systemPrompt: 'Implement the task; checkpoint all task state.', tools: ['Make'], omitInheritedContext: true },
      prompt: 'Implement a.ts and b.ts and record the test evidence.', provider, maxTurns: 20,
      tools: [{ name: 'Make', description: 'Edit the requested file and return test evidence.', parameters: { type: 'object' } }],
      dispatchTool: async (_name, args) => {
        if (args.output) return original;
        if (args.file !== 'a.ts' && args.file !== 'b.ts') throw new Error('Invalid synthetic file');
        writeFileSync(join(root, args.file), 'export const implemented = true;\n');
        return 'FAIL: b.test.ts';
      },
    });
    for await (const _event of events) { /* drive the real body */ }
    const persisted = readState(task.messages);
    const ok = task.state === (mode === 'abort-after-compact' ? 'error' : 'done') && stateSeen === 5 && persisted?.compactions === 5
      && JSON.stringify(task.messages).length < 20000
      && readFileSync(join(root, 'a.ts'), 'utf8').includes('implemented')
      && readFileSync(join(root, 'b.ts'), 'utf8').includes('implemented')
      && (mode !== 'oversized-state' || rejected) && (mode !== 'output-recovery' || recovered);
    ctx.recorder.event('context-proof', { mode, state: task.state, error: task.error, stateSeen, persisted, rejected, recovered });
    return ok ? { ok: true } : { ok: false, reason: 'context invariant failed', diff: JSON.stringify({ state: task.state, error: task.error, stateSeen, persisted, rejected, recovered }) };
  },
}));
