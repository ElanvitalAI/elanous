// GOAL-SHARED-RED-12FC74B534F77ACFA3E3801D — production dispatchAgent admission proof.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { SessionCache } from '../../../session/cache.js';
import {
  AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
  countLiveBackgroundFanout,
  countSessionBackgroundFanout,
  dispatchAgent,
} from '../../../skills/tools/agent.js';
import type { LLMMessage, LLMProvider } from '../../../llm.js';
import type { AgentDefinition } from '../../../agent/types.js';

const definition: AgentDefinition = {
  name: 'proof-worker',
  systemPrompt: 'You are a proof worker.',
  tools: [],
};

function gatedProvider(calls: { count: number }, releases: Array<() => void>): LLMProvider {
  return {
    name: 'sim-proof-gated',
    defaultModel: 'sim-proof-model',
    available: () => true,
    async *streamChat(_messages: LLMMessage[]) {
      calls.count += 1;
      await new Promise<void>(resolve => releases.push(resolve));
      yield { type: 'text', delta: 'proof worker done' };
    },
    async *chat() {},
  };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>(resolve => setTimeout(resolve, 2));
  }
  throw new Error(`timed out waiting for ${label}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-12FC74B534F77ACFA3E3801D-PROOF',
  title: 'Aborted shared admission waits are removed and refused without spawning',
  async run(ctx) {
    const calls = { count: 0 };
    const releases: Array<() => void> = [];
    const sessionCache = new SessionCache();
    const provider = gatedProvider(calls, releases);
    const opts = { provider, sessionCache, resolveAgentDef: () => definition };
    const abort = new AbortController();

    try {
      for (let i = 0; i < AGENT_TOOL_BACKGROUND_FANOUT_CEILING; i++) {
        await dispatchAgent({
          description: `sim live worker ${i}`,
          prompt: `sim live work ${i}`,
          run_in_background: true,
        }, opts);
      }
      await waitFor(
        () => calls.count === AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
        'the production fan-out ceiling to be full',
      );

      const waiting = dispatchAgent({
        description: 'sim aborted waiter',
        prompt: 'sim aborted waiter work',
        run_in_background: true,
        wait_for_slot: true,
      }, { ...opts, signal: abort.signal });
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      abort.abort();
      const refused = await waiting;

      // Independent literals: refusal, no provider spawn, and no replacement
      // spawn after the aborted entry's slot is released.
      if (refused.taskId !== 'background-fanout-limit') {
        return simWorldFailure('aborted admission was not refused', String(refused.taskId));
      }
      if (!refused.output.includes('NOT SPAWNED')) {
        return simWorldFailure('refusal did not report NOT SPAWNED', refused.output);
      }
      if (calls.count !== AGENT_TOOL_BACKGROUND_FANOUT_CEILING) {
        return simWorldFailure('aborted wait spawned an agent', String(calls.count));
      }

      releases[0]!();
      await waitFor(
        () => countLiveBackgroundFanout(globalAgentRegistry.list()) === AGENT_TOOL_BACKGROUND_FANOUT_CEILING - 1,
        'the released live worker to finish',
      );
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      if (calls.count !== AGENT_TOOL_BACKGROUND_FANOUT_CEILING) {
        return simWorldFailure('aborted queue entry spawned after release', String(calls.count));
      }
      if (countSessionBackgroundFanout(sessionCache) !== AGENT_TOOL_BACKGROUND_FANOUT_CEILING - 1) {
        return simWorldFailure('aborted queue entry retained a reservation', String(countSessionBackgroundFanout(sessionCache)));
      }
      ctx.recorder.event('aborted-admission-refused', {
        refused: true,
        spawnedAfterAbort: false,
        sharedQueueEntryRemoved: true,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('production admission proof errored', error instanceof Error ? error.message : String(error));
    } finally {
      for (const release of releases) release();
      globalAgentRegistry.clear();
    }
  },
}];
