// Exercise the production dispatch queue with a gated fake provider.
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, dispatchAgent, countLiveBackgroundFanout } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider, LLMMessage } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const until = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= until) throw new Error(`timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-3567FB875F4402D4BCF840D0-PROOF',
  title: 'Shared admission priority and FIFO',
  async run(ctx) {
    const releases: Array<() => void> = [];
    const prompts: string[] = [];
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat(messages: LLMMessage[]) {
        const task = messages.find(m => m.role === 'user');
        prompts.push(typeof task?.content === 'string' ? task.content : '');
        await new Promise<void>(resolve => { releases.push(resolve); });
        yield { type: 'text', delta: 'done' };
      },
      async *chat() {},
    };
    const sessionCache = new SessionCache();
    const opts = { provider, sessionCache, resolveAgentDef: () => ({ name: 'value-investor', systemPrompt: 'worker', tools: ['Bash'] }) };
    globalAgentRegistry.clear();
    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        await dispatchAgent({ description: `live ${i}`, prompt: `live work ${i}`, run_in_background: true }, opts);
      }
      await waitFor(() => releases.length === AGENT_TOOL_BACKGROUND_FANOUT_CEILING, 'fill ceiling');
      const a = dispatchAgent({ description: 'general A', prompt: 'queued general A work', run_in_background: true }, opts);
      const b = dispatchAgent({ description: 'general B', prompt: 'queued general B work', run_in_background: true }, opts);
      const s = dispatchAgent({ description: 'subagent', prompt: 'queued subagent work', subagent_type: 'value-investor', run_in_background: true }, opts);
      await new Promise(resolve => setTimeout(resolve, 50));
      for (let i = 0; i < 3; i++) {
        releases[i]!();
        await waitFor(() => prompts.length === AGENT_TOOL_BACKGROUND_FANOUT_CEILING + i + 1, `admission ${i}`);
      }
      const receipts = await Promise.all([a, b, s]);
      const order = prompts.filter(p => p.includes('queued ')).map(p => (p.match(/queued (general [AB]|subagent) work/) ?? [])[1]);
      ctx.recorder.event('admission-order', { order, universeRoot: ctx.universeRoot });
      if (JSON.stringify(order) !== JSON.stringify(['subagent', 'general A', 'general B'])) {
        return { ok: false, reason: 'wrong admission order', diff: JSON.stringify(order) };
      }
      if (receipts.some(r => !r.background || r.taskId === 'background-fanout-limit' || r.taskId === 'dedup')) {
        return { ok: false, reason: 'waiter did not spawn', diff: JSON.stringify(receipts) };
      }
      return { ok: true };
    } finally {
      globalAgentRegistry.clear();
      for (const release of releases) release();
      await waitFor(() => countLiveBackgroundFanout(globalAgentRegistry.list()) === 0, 'drain');
    }
  },
}];
