import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import { activeSubagentOverflow, bindSubagentOverflow } from '../../../worker/subagent-overflow.js';
import type { SimWorldScenario } from '../types.js';

const wait = async (predicate: () => boolean) => {
  const until = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > until) throw new Error('timed out waiting for task'); await new Promise(r => setTimeout(r, 5)); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6DF7C1B77DAFD7BC6D42D9D5-PROOF',
  title: 'Unbound agent overflow dispatches to a worker',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'agent-overflow-proof');
    mkdirSync(root, { recursive: true });
    const unrelated = join(root, 'unrelated-change.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const releases: Array<() => void> = [];
    let localCalls = 0;
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { localCalls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'local answer' }; }, async *chat() {} };
    const cache = new SessionCache();
    const calls: string[] = [];
    const completions: string[] = [];
    const previous = activeSubagentOverflow();
    bindSubagentOverflow(null);
    const sub = globalAgentRegistry.onTaskDone(t => { if (t.result === 'remote answer') completions.push(t.id); });
    try {
      const opts = { provider, sessionCache: cache, resolveAgentDef: () => ({ name: 'researcher', systemPrompt: 'Research.', tools: [] }),
        overflowLiveOptions: { timeoutMs: 10000, hostNames: async () => ['fake-worker'], densityHosts: () => [],
          probe: async () => ({ ramTotalMb: 32768, ramFreeMb: 24000, cpus: 16, load1: 0 }),
          captureUniverse: async () => ({ patch: null, stamp: { kind: 'test' as const, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'proof', stateRootName: 'proof' } }),
          log: () => {}, ssh: async (host: string, _command: string, stdin: string | null) => { calls.push(`${host}:${stdin?.includes('overflow prompt')}`); return { code: 0, stdout: '{"reply":"remote answer"}', stderr: '' }; } } };
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++)
        await dispatchAgent({ description: `local ${i}`, prompt: `local ${i}` }, opts);
      await wait(() => localCalls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING);
      const result = await dispatchAgent({ description: 'overflow', prompt: 'overflow prompt' }, opts);
      if (result.output.startsWith('(running on worker host ')) await wait(() => globalAgentRegistry.get(result.taskId)?.state === 'done');
      const task = globalAgentRegistry.get(result.taskId);
      const evidence = { receipt: result.output, state: task?.state, answer: task?.result, calls, completions, unrelated: readFileSync(unrelated, 'utf8') };
      ctx.recorder.event('agent-overflow', evidence);
      if (result.output !== `(running on worker host fake-worker — taskId=${result.taskId})` || task?.state !== 'done' || task.result !== 'remote answer' || JSON.stringify(calls) !== '["fake-worker:true"]' || JSON.stringify(completions) !== JSON.stringify([result.taskId]))
        return { ok: false, reason: 'unbound overflow did not complete remotely', diff: JSON.stringify(evidence) };
      if (readFileSync(unrelated, 'utf8') !== 'unrelated pull request change\n')
        return { ok: false, reason: 'unrelated change was altered', diff: JSON.stringify(evidence) };
      return { ok: true };
    } finally {
      for (let i = 0; countSessionBackgroundFanout(cache) > 0 && i < 2000; i++) {
        releases.splice(0).forEach(r => r());
        await new Promise(r => setTimeout(r, 5));
      }
      await wait(() => countSessionBackgroundFanout(cache) === 0);
      sub.dispose(); bindSubagentOverflow(previous);
    }
  },
}];
