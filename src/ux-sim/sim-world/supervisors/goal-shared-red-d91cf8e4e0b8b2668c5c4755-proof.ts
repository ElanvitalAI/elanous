import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import { bindSubagentOverflow } from '../../../worker/subagent-overflow.js';
import { HostOfflineError } from '../../../worker/subagent-scale-out.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-D91CF8E4E0B8B2668C5C4755-PROOF',
  title: 'Agent overflow redispatches offline host exactly once',
  async run(ctx) {
    const releases: Array<() => void> = [];
    let localCalls = 0;
    const provider: LLMProvider = {
      name: 'parked', defaultModel: 'parked', available: () => true,
      async *streamChat() { localCalls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'local done' }; },
      async *chat() {},
    };
    const cache = new SessionCache();
    const runs: string[] = [];
    const completions: string[] = [];
    let finish: ((value: { ok: true; output: string }) => void) | undefined;
    let subscription: { dispose(): void } | undefined;
    const sentinel = join(ctx.universeRoot, 'unrelated-pr', 'change.txt');
    mkdirSync(join(ctx.universeRoot, 'unrelated-pr'), { recursive: true });
    writeFileSync(sentinel, 'unrelated change\n');
    bindSubagentOverflow({
      async hosts() { return [{ name: 'worker-b', target: 'child-harness', online: true, freeSlots: 6 }, { name: 'worker-a', target: 'child-harness', online: true, freeSlots: 2 }]; },
      runRemote(env, host) {
        runs.push(`${host}:${env.prompt}`);
        if (host === 'worker-b') return Promise.reject(new HostOfflineError(host));
        return new Promise(resolve => { finish = resolve; });
      },
    });
    try {
      const options = { provider, sessionCache: cache, resolveAgentDef: () => ({ name: 'researcher', systemPrompt: 'Research.', tools: [] }) };
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) await dispatchAgent({ description: `local ${i}`, prompt: `local ${i}`, run_in_background: true }, options);
      await waitFor(() => localCalls === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'local calls');
      subscription = globalAgentRegistry.onTaskDone(task => { completions.push(`${task.id}:${task.state}:${task.result}`); });
      const task = await dispatchAgent({ description: 'overflow', prompt: 'p2', run_in_background: true }, options);
      await waitFor(() => finish !== undefined, 'redispatch');
      if (JSON.stringify(runs) !== JSON.stringify(['worker-b:p2', 'worker-a:p2'])) return simWorldFailure(`wrong dispatch sequence: ${JSON.stringify(runs)}`);
      finish!({ ok: true, output: 'from worker-a' });
      await waitFor(() => completions.length > 0 || globalAgentRegistry.get(task.taskId)?.state === 'done', 'completion');
      await new Promise(resolve => setTimeout(resolve, 30));
      if (JSON.stringify(completions) !== JSON.stringify([`${task.taskId}:done:from worker-a`]) || globalAgentRegistry.get(task.taskId)?.state !== 'done') return simWorldFailure(`wrong completion: ${JSON.stringify(completions)} state=${JSON.stringify(globalAgentRegistry.get(task.taskId))}`);
      if (readFileSync(sentinel, 'utf8') !== 'unrelated change\n') return simWorldFailure('unrelated change was modified');
      ctx.recorder.event('overflow.redispatched', { runs, completions: completions.length });
      return { ok: true };
    } finally {
      subscription?.dispose();
      bindSubagentOverflow(null);
      for (const release of releases) release();
      await waitFor(() => countSessionBackgroundFanout(cache) === 0, 'drain');
      globalAgentRegistry.clear();
    }
  },
}];
