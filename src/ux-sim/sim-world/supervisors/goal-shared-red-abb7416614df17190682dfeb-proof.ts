import { dispatchAgent, countSessionBackgroundFanout } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { withTestFixtureProvider } from '../../fake-llm.js';

async function waitFor(condition: () => boolean): Promise<void> {
  // source: #63701 — bound the wait for background state and cleanup.
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for agent state');
    // Yield until the asynchronous registry update becomes visible.
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-ABB7416614DF17190682DFEB-PROOF',
  title: 'Background fan-out limit and terminal slot',
  async run(ctx) {
    let calls = 0;
    const releases: Array<() => void> = [];
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() {
        calls++;
        await new Promise<void>(resolve => releases.push(resolve));
        yield { type: 'text', delta: 'fanout-provider-answer' };
      },
      async *chat() {},
    };
    const cache = new SessionCache();
    const opts = { provider, sessionCache: cache, resolveAgentDef: () => ({ name: 'fake', systemPrompt: 'fake', tools: [] }) };
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('fanout-check', { name, actual, expected });
      if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${actual}`);
    };
    // source: graphs/policies/subagent-scale-out.yaml — eight is the session cap exercised here.
    return await withTestFixtureProvider(provider, async () => {
    try {
      const launches = await Promise.all(Array.from({ length: 8 }, (_, i) => dispatchAgent({ description: `worker ${i}`, prompt: `work ${i}`, run_in_background: true, wait_for_slot: false }, opts)));
      await waitFor(() => calls === 8);
      check('eight spawned', launches.filter(r => r.background && r.taskId !== 'background-fanout-limit').length, 8);
      check('eight live reservations', countSessionBackgroundFanout(cache), 8);
      const before = cache.size;
      const ninth = await dispatchAgent({ description: 'ninth', prompt: 'ninth', run_in_background: true, wait_for_slot: false }, opts);
      check('ninth refused', ninth.taskId, 'background-fanout-limit');
      check('ninth spawn', calls - 8, 0);
      check('ninth noteSeen', cache.size - before, 0);
      releases[0]!();
      await waitFor(() => globalAgentRegistry.get(launches[0]!.taskId)?.state === 'done');
      check('completed provider answer', globalAgentRegistry.get(launches[0]!.taskId)?.result, 'fanout-provider-answer');
      await waitFor(() => countSessionBackgroundFanout(cache) === 7);
      const retry = await dispatchAgent({ description: 'ninth', prompt: 'ninth', run_in_background: true, wait_for_slot: false }, opts);
      await waitFor(() => calls === 9);
      check('retry spawned', retry.background, true);
      check('retry not refused', retry.taskId === 'background-fanout-limit', false);
      check('reentry provider calls', calls, 9);
    } catch (error) {
      failures.push(String(error));
    } finally {
      for (const release of releases) release();
      try { await waitFor(() => countSessionBackgroundFanout(cache) === 0); } catch (error) { failures.push(String(error)); }
    }
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
    });
  },
}, {
  id: 'GOAL-LAND-REPAIR-63701-PROOF',
  title: 'Fan-out refusal and reentry under the simulation fence',
  run(ctx) { return simWorldScenarios[0]!.run(ctx); },
}];
