// RELAY-MOVE-KEEPS-GEMINI (12-25 13:12): the relay of HQ was replaced, about twenty Gemini processes started at once on a busy machine, and none
// answered within the 5 s of a personal computer. Each miss shut the brain for a minute: 126 failed answers and three goals in two minutes.
import { deepEqual, equal, match } from 'node:assert/strict';
import { join } from 'node:path';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { acpLlmPoolFor, disposeAcpLlmPools } from '../../../llm/acp-llm/pool-registry.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { seatPools } from '../../../llm/brain-relay/seats.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = join(import.meta.dir, '../../../..');
const AT_ONCE = 20, STEP_MS = 30;   // not-policy: scene size and clock · the last of twenty is ready after 600 ms

/** Twenty processes that share one busy machine: the n-th is ready n steps after it starts. `hang` = never. */
function machine(startProbeMs: number, hang = false) {
  let n = 0;
  const createAgent = () => { const place = ++n;
    return { alive: true, pid: null, start: () => hang ? new Promise<void>(() => {}) : Bun.sleep(place * STEP_MS), stop: async () => {}, whenExited: () => new Promise(() => {}) } as never; };
  return new AcpLlmPool({ ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
    { createAgent, policy: { ...defaultPoolPolicy(), maxWorkers: AT_ONCE, startProbeMs } } as never);
}
async function startAll(pool: AcpLlmPool): Promise<{ ready: number; said: string[] }> {
  const got = await Promise.allSettled(Array.from({ length: AT_ONCE }, () => pool.lease()));
  const said = got.flatMap(r => r.status === 'rejected' ? [String((r.reason as Error).message)] : []);
  return { ready: AT_ONCE - said.length, said };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-MOVE-KEEPS-GEMINI', title: 'Twenty Gemini processes that start at once after a relay move all answer',
  async run(ctx) {
    const pools: AcpLlmPool[] = [];
    try {
      const policy = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml')).policy;
      const alone = defaultPoolPolicy().startProbeMs;
      // Core: the relay gives the processes of HQ its own time.
      seatPools(policy);
      const onHq = acpLlmPoolFor('agy').policy.startProbeMs;
      equal(onHq, policy.brainStartSec * 1000);
      const scale = 40;   // not-policy: scene clock · 45 s → 1,125 ms, 20 s → 500 ms
      const before = machine(alone / scale), after = machine(onHq / scale); pools.push(before, after);
      const old = await startAll(before), now = await startAll(after);
      deepEqual({ ready: now.ready, said: now.said }, { ready: AT_ONCE, said: [] });
      equal(old.ready < AT_ONCE, true, 'the old limit loses some of the twenty');
      // Edge: a process that never answers is still given up, in one sentence, after the time of the relay.
      const dead = machine(STEP_MS, true); pools.push(dead);
      const gone = await startAll(dead);
      equal(gone.ready, 0); match(gone.said[0]!, /did not start within/u);
      // Edge: a changed value is used at the next look, and a personal computer keeps its short limit.
      seatPools({ ...policy, brainStartSec: 7 });
      equal(acpLlmPoolFor('agy').policy.startProbeMs, 7000); equal(defaultPoolPolicy().startProbeMs, alone);
      ctx.recorder.event('relay.move-keeps-gemini', { atOnce: AT_ONCE, before: old.ready, after: now.ready });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'Gemini processes are lost when the relay moves', diff: e instanceof Error ? e.stack ?? e.message : String(e) }; }
    finally { await Promise.all(pools.map(p => p.dispose())); await disposeAcpLlmPools(); }
  },
}];
