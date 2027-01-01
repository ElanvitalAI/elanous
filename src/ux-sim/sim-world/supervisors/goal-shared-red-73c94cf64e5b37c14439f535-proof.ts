import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING as ceiling, countSessionBackgroundFanout, dispatchAgent } from '../../../skills/tools/agent.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-73C94CF64E5B37C14439F535-PROOF',
  title: 'Definition failures release fan-out reservations',
  async run(ctx) {
    const sessionCache = new SessionCache();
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
    const errors: string[] = [];
    const wait = async (predicate: () => boolean) => {
      const end = Date.now() + 5000;
      while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
      return predicate();
    };
    try {
      for (let i = 0; i <= ceiling; i++) {
        try {
          await dispatchAgent({ description: `failure ${i}`, prompt: `failure ${i}`, run_in_background: true, wait_for_slot: false },
            { provider, sessionCache, cwd: ctx.universeRoot, resolveAgentDef: () => { throw new Error('resolver failed'); } });
          errors.push('failure did not throw');
        } catch (e) {
          if (!(e instanceof Error) || e.message !== 'resolver failed') errors.push('wrong resolver error');
        }
        if (countSessionBackgroundFanout(sessionCache) !== 0) errors.push('failed resolution retained reservation');
      }
      const opts = { provider, sessionCache, cwd: ctx.universeRoot, resolveAgentDef: () => ({ name: 'fake', systemPrompt: 'fake', tools: [] }) };
      for (let i = 0; i < ceiling; i++) {
        const result = await dispatchAgent({ description: `worker ${i}`, prompt: `worker ${i}`, run_in_background: true, wait_for_slot: false }, opts);
        if (result.background !== true) errors.push('later launch refused');
      }
      if (!await wait(() => calls === ceiling)) errors.push('later workers did not start');
      const extra = await dispatchAgent({ description: 'extra', prompt: 'extra', run_in_background: true, wait_for_slot: false }, opts);
      if (extra.taskId !== 'background-fanout-limit' || calls !== ceiling) errors.push('ceiling exceeded');
    } finally {
      for (const release of releases) release();
      if (!await wait(() => countSessionBackgroundFanout(sessionCache) === 0)) errors.push('workers did not drain');
    }
    ctx.recorder.event('fanout-proof', { errors, calls });
    return { ok: errors.length === 0, diff: errors.join('; '), reason: errors.length ? errors.join('; ') : 'failures release slots and later launches respect ceiling' };
  },
}];
