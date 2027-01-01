// Exercise the production dispatch door with a parked fake brain.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchAgent, AGENT_TOOL_BACKGROUND_FANOUT_CEILING, countSessionBackgroundFanout } from '../../../skills/tools/agent.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import type { LLMProvider } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-CD887643030B75A625F00673-PROOF',
  title: 'Concurrent background dispatch reserves the last slot atomically',
  async run(ctx) {
    const releases: Array<() => void> = [];
    let calls = 0;
    const provider: LLMProvider = {
      name: 'sim', defaultModel: 'sim', available: () => true,
      async *streamChat() {
        calls++;
        await new Promise<void>(resolve => releases.push(resolve));
        yield { type: 'text', delta: 'finished' };
      },
      async *chat() {},
    };
    const sessionCache = new SessionCache();
    const opts = { provider, sessionCache, resolveAgentDef: () => ({ name: 'sim', systemPrompt: 'sim', tools: [] }) };
    const unrelated = join(ctx.universeRoot, 'unrelated-change.txt');
    mkdirSync(ctx.universeRoot, { recursive: true });
    writeFileSync(unrelated, 'unrelated change remains intact\n');
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 10000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for background workers');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };
    globalAgentRegistry.clear();
    try {
      const cap = AGENT_TOOL_BACKGROUND_FANOUT_CEILING;
      for (let i = 0; i < cap - 1; i++) {
        await dispatchAgent({ description: `worker ${i}`, prompt: `work ${i}`, run_in_background: true }, opts);
      }
      await waitFor(() => calls === cap - 1);
      const results = await Promise.all(['a', 'b'].map(name => dispatchAgent({
        description: `race ${name}`, prompt: `race work ${name}`, run_in_background: true, wait_for_slot: false,
      }, opts)));
      assert.equal(results.filter(r => r.taskId === 'background-fanout-limit').length, 1, 'C1 one refused');
      assert.equal(results.filter(r => r.background === true).length, 1, 'C1 one admitted');
      assert.equal(countSessionBackgroundFanout(sessionCache) - cap, 0, 'C1 exactly the ceiling reserved');
      await waitFor(() => calls === cap);
      assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated change remains intact\n', 'E1 unrelated file remains');
      ctx.recorder.event('atomic-fanout', { refused: 1, admitted: 1, excess: 0 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally {
      for (const release of releases) release();
      await waitFor(() => countSessionBackgroundFanout(sessionCache) === 0);
      globalAgentRegistry.clear();
    }
  },
}];
