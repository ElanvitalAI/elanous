// Synthetic failures enter through AgentRegistry.spawn → runAgent → real tool loop.
import { AgentRegistry } from '../../../agent/registry.js';
import { SubagentFailure, loadRecoveryPolicy, type RecoveryPorts } from '../../../agent/recovery.js';
import type { LLMProvider, LLMMessage } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = ['PROOF', 'HEAVY', 'QUOTA', 'REDS', 'CRASH', 'GRAPH-CRASH', 'TOOLS', 'TIMEOUT', 'CANCEL', 'UNBOUND', 'FIX-PROOF', 'NO-POLICY'].map(sceneKind => ({
  id: `GOAL-SUBAGENT-RETRY-ESCALATE-LADDER-${sceneKind}`,
  title: `L2 implementation recovery: ${sceneKind.toLowerCase()}`,
  async run(ctx) {
    const kind = sceneKind === 'FIX-PROOF' ? 'CRASH' : sceneKind;
    // This scene owns both injected providers; preserve their synthetic tool/fault streams.
    const keys = ['ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER'] as const;
    const saved = keys.map(key => process.env[key]);
    for (const key of keys) delete process.env[key];
    try {
      let calls = 0, edits = 0, handoffs = 0, resumed = false;
      const failures: string[] = [];
      const decisions: string[] = [], delays: number[] = [], files = new Set<string>();
      let lastMessages: LLMMessage[] = [];
      const registry = new AgentRegistry();
      const replacement: LLMProvider = {
        name: 'synthetic-replacement', defaultModel: 'synthetic', available: () => true,
        async *chat() {}, async *streamChat() { yield { type: 'text', delta: 'Verified.' }; },
      };
      const provider: LLMProvider = {
        name: 'synthetic-primary', defaultModel: 'synthetic', available: () => true,
        async *chat() {},
        async *streamChat(messages, opts) {
          calls++; lastMessages = messages;
          if (kind === 'NO-POLICY') throw new Error('synthetic original cause');
          if (kind === 'HEAVY' && calls <= 8) {
            yield { type: 'tool_call', id: `edit-${calls}`, name: 'Edit', args: { file: `f${calls}.ts` } }; return;
          }
          if ((kind === 'HEAVY' && calls === 9) || (kind === 'PROOF' && calls === 2)) {
            yield { type: 'tool_call', id: 'verify', name: 'Bash', args: { command: 'bun test' } }; return;
          }
          if (kind === 'QUOTA') throw new SubagentFailure('quota', 'quota exhausted');
          if (kind === 'TIMEOUT' && !decisions.includes('retry')) {
            await new Promise<void>((_, reject) => {
              if (opts?.signal?.aborted) reject(opts.signal.reason);
              else opts?.signal?.addEventListener('abort', () => reject(opts.signal?.reason), { once: true });
            });
          }
          if (kind === 'CANCEL') { handle.task.controller.abort(); throw new Error('cancelled'); }
          if (kind === 'REDS' || kind === 'UNBOUND' || kind === 'TOOLS') {
            if (calls % 2) yield { type: 'tool_call', id: `test-${calls}`, name: 'Bash', args: { command: 'bun test' } };
            else yield { type: 'text', delta: 'Verification reported.' };
            return;
          }
          if ((kind === 'CRASH' || kind === 'GRAPH-CRASH') && calls === 2) throw new SubagentFailure('crash', 'synthetic body crash');
          if ((kind === 'CRASH' || kind === 'GRAPH-CRASH') && calls > 2) {
            resumed = JSON.stringify(messages).includes('Completed tool receipts') && files.has('a.ts');
            yield { type: 'text', delta: 'Verified.' }; return;
          }
          if (calls === 1 && kind !== 'TIMEOUT') {
            yield { type: 'tool_call', id: 'a', name: 'Edit', args: { file: 'a.ts' } };
            yield { type: 'tool_call', id: 'b', name: 'Edit', args: { file: 'b.ts' } }; return;
          }
          yield { type: 'text', delta: 'Verified.' };
        },
      };
      const policy = { ...loadRecoveryPolicy(), ...(kind === 'TIMEOUT' ? { timeoutMs: 10 } : {}) };
      const recovery: RecoveryPorts = {
        policy, record: row => { if (row.action === 'failed') failures.push(String(row.kind)); decisions.push(String(row.action)); ctx.recorder.event('recovery', row); },
        wait: async ms => { delays.push(ms); },
        selectBrain: async excluded => excluded.has(provider.name) ? { provider: replacement } : null,
        ...(kind === 'UNBOUND' ? {} : { escalate: async (handoff: Parameters<NonNullable<RecoveryPorts['escalate']>>[0]) => {
          handoffs++;
          if (handoff.from !== 'L2' || handoff.to !== 'L3' || handoff.attempts !== 3 || handoff.taskId !== handle.task.id
            || !JSON.stringify(handoff.messages).includes('Repair and verify')) throw new Error('invalid handoff');
          return 'L3 verified.';
        } }),
      };
      const handle = registry.spawn({
        definition: { name: 'synthetic-implementer', systemPrompt: 'Implement and verify.', tools: ['Edit', 'Bash'] },
        prompt: kind === 'GRAPH-CRASH' ? '1. Edit files\n2. Run tests\n3. Verify' : 'Implement both files and verify.', provider, recovery: kind === 'NO-POLICY' ? undefined : recovery,
        tools: ['Edit', 'Bash'].map(name => ({ name, description: name, parameters: { type: 'object' } })),
        dispatchTool: async (name, args) => {
          if (name === 'Bash') {
            if (kind === 'TOOLS' && !decisions.includes('retry')) throw new Error('synthetic tool outage');
            return { exitCode: ['TOOLS', 'PROOF', 'HEAVY'].includes(kind) ? 0 : 1 };
          }
          edits++; files.add(String(args.file)); return { ok: true };
        },
      });
      const terminals: string[] = [];
      for await (const event of handle.events) if (event.type === 'done' || event.type === 'error' || (event.type === 'status' && event.stage === 'aborted')) terminals.push(event.type);
      const got = { state: handle.task.state, result: handle.task.result, handoffs, decisions, delays, edits, resumed };
      ctx.recorder.event('terminal', got);
      const failure = (reason: string) => ({ ok: false as const, reason, diff: JSON.stringify(got) });
      if (terminals.length !== 1) return failure('expected exactly one terminal');
      if (kind === 'NO-POLICY') return handle.task.state === 'error' && handle.task.error === 'synthetic original cause' && calls === 1 && decisions.length === 0 ? { ok: true } : failure('unconfigured ladder changed the failure');
      if (kind === 'CANCEL') return handle.task.state === 'aborted' && handoffs === 0 && decisions.includes('cancelled') ? { ok: true } : failure('cancel retried');
      if (kind === 'UNBOUND') return handle.task.state === 'error' && handle.task.error?.includes('handoff unavailable') && handle.task.error.includes('Bash failed') ? { ok: true } : failure('failure silently lost');
      if (handle.task.state !== 'done') return failure('recovery did not complete');
      if (kind === 'QUOTA' && (!decisions.includes('switch-brain') || handle.task.result !== 'Verified.')) return failure('quota did not switch');
      if (kind === 'REDS' && (failures.join(',') !== 'test-red,test-red,test-red' || handoffs !== 1 || JSON.stringify(delays) !== '[1000,2000]' || handle.task.result !== 'L3 verified.')) return failure('three REDs did not escalate once');
      if ((kind === 'CRASH' || kind === 'GRAPH-CRASH') && (!resumed || edits !== 2 || !decisions.includes('resume'))) return failure('crash lost checkpoint');
      if (kind === 'TIMEOUT' && (!decisions.includes('retry') || handoffs !== 0)) return failure('timeout not recovered');
      if (kind === 'TOOLS' && (failures[0] !== 'tool-error' || !decisions.includes('retry') || handoffs !== 0)) return failure('tool error not recovered');
      if (kind === 'HEAVY' && (decisions.join(',') !== 'attempt,completed' || files.size !== 8 || handle.task.toolCallCount !== 9 || calls !== 10)) return failure('heavy work stopped early');
      if (kind === 'PROOF' && (handle.task.toolCallCount !== 3 || files.size !== 2 || !decisions.includes('completed') || lastMessages.length === 0)) return failure('body did not implement files');
      return { ok: true };
    } finally {
      keys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
    }
  },
}));
