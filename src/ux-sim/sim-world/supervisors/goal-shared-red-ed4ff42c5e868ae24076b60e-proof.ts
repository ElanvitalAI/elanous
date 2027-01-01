import { dispatchAgent, countSessionBackgroundFanout } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-ED4FF42C5E868AE24076B60E-PROOF',
  title: 'Background fan-out stays within each session',
  async run(ctx) {
    const releases: Array<() => void> = [];
    let calls = 0;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() {
        calls++;
        await new Promise<void>(resolve => releases.push(resolve));
        yield { type: 'text', delta: 'done' };
      },
      async *chat() {},
    };
    const a = new SessionCache(), b = new SessionCache();
    const def = { name: 'proof', systemPrompt: 'Do the task.', tools: [] };
    const optsA = { provider, sessionCache: a, resolveAgentDef: () => def };
    const optsB = { provider, sessionCache: b, resolveAgentDef: () => def };
    const wait = async (predicate: () => boolean) => {
      const until = Date.now() + 5000;
      while (!predicate()) {
        if (Date.now() >= until) throw new Error('timed out waiting for background workers');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };
    try {
      for (let i = 0; i < 8; i++) {
        const r = await dispatchAgent({ description: `A ${i}`, prompt: `A work ${i}`, run_in_background: true, wait_for_slot: false }, optsA);
        if (!r.background) return { ok: false, reason: 'Session A did not launch eight tasks', diff: JSON.stringify(r) };
      }
      await wait(() => calls === 8);
      const first = await dispatchAgent({ description: 'B first', prompt: 'B first work', run_in_background: true, wait_for_slot: false }, optsB);
      if (!first.background || first.taskId === 'background-fanout-limit') {
        return { ok: false, reason: 'Session B first launch was refused', diff: JSON.stringify(first) };
      }
      await wait(() => calls === 9);
      const seen = { a: countSessionBackgroundFanout(a), b: countSessionBackgroundFanout(b), background: first.background, refused: first.taskId === 'background-fanout-limit', calls };
      ctx.recorder.event('session.fanout', seen);
      return JSON.stringify(seen) === JSON.stringify({ a: 8, b: 1, background: true, refused: false, calls: 9 })
        ? { ok: true } : { ok: false, reason: 'Background fan-out crossed session boundary', diff: JSON.stringify(seen) };
    } finally {
      for (const release of releases) release();
      await wait(() => countSessionBackgroundFanout(a) === 0 && countSessionBackgroundFanout(b) === 0);
    }
  },
}];
