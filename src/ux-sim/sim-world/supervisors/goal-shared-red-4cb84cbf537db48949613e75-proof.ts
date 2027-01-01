import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-4CB84CBF537DB48949613E75-PROOF',
  title: 'Admitted failure transfers its shared slot',
  async run(ctx) {
    const releases: Array<() => void> = [];
    const prompts: string[] = [];
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat(messages) {
        const task = messages.find(message => message.role === 'user');
        prompts.push(typeof task?.content === 'string' ? task.content : 'unknown');
        await new Promise<void>(resolve => releases.push(resolve));
        yield { type: 'text', delta: 'done' };
      },
      async *chat() {},
    };
    const sessionCache = new SessionCache();
    const opts = { provider, sessionCache, resolveAgentDef: (name: string) => {
      if (name === 'value-investor') throw new Error('resolver failed');
      return { name, systemPrompt: 'test', tools: [] };
    } };
    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        await dispatchAgent({ description: `live ${i}`, prompt: `work ${i}`, run_in_background: true }, opts);
      }
      await waitFor(() => releases.length === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'initial workers');
      const throwing = dispatchAgent({ description: 'throwing', prompt: 'throwing work', subagent_type: 'value-investor', run_in_background: true, wait_for_slot: true }, opts);
      const failed = throwing.then(() => 'unexpected success', error => error instanceof Error ? error.message : 'unknown');
      let admitted = false;
      const next = dispatchAgent({ description: 'next', prompt: 'next work', run_in_background: true, wait_for_slot: true }, opts);
      void next.then(() => { admitted = true; });
      releases[0]!();
      if (await failed !== 'resolver failed') throw new Error('expected resolver failure');
      await waitFor(() => admitted, 'next waiter after failure');
      const result = await next;
      await waitFor(() => prompts.length === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + 1, 'next provider call');
      if (result.background !== true || !prompts.at(-1)?.includes('next work')) throw new Error('next waiter did not spawn');
      if (countSessionBackgroundFanout(sessionCache) - AGENT_TOOL_BACKGROUND_FANOUT_CEILING !== 0) throw new Error('capacity leaked');
      ctx.recorder.event('admission.failure-handoff', { rejected: 'resolver failed', nextSpawned: true, capacityDelta: 0, universe: ctx.universeRoot });
      return { ok: true };
    } finally {
      for (const release of releases) release();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0, 'workers drain');
    }
  },
}];
