// Real batch, agent body and relay on a synthetic host; only memory, transport and brain are fake.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { AgentRegistry } from '../../../agent/registry.js';
import { ownBrain } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import type { LLMProvider } from '../../../llm/types.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { agentRegistrySubagentPort, createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-TURN-ENDS-WITH-ITS-BODY',
  title: 'A memory-stopped body releases its relay turn before restarting',
  async run(ctx) { return ownBrain(async () => {
    let calls = 0, aborted = false;
    const brain: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
      async *chat() {}, async *streamChat(_messages, options = {}) {
        calls++;
        if (calls === 1) {
          await new Promise<void>(resolve => {
            if (options.signal?.aborted) { aborted = true; resolve(); return; }
            options.signal?.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
          });
          return;
        }
        yield { type: 'text', delta: 'The work is complete.' };
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['fake'], perCapsuleMax: 1, queueWaitSec: 0.1, turnTimeoutSec: 5,
      backends: { fake: { id: 'fake', route: 'fake', payer: 'fake', maxSessions: 1, enabled: true } } };
    const admission = new RelayAdmission(policy);
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'sim-token', tailnetPeer: () => '100.64.0.7',
      refOf: () => ({ ref: 'fake:sim', provider: 'fake' }), provider: () => brain, endSession: () => 1, record: () => {} });
    const refusals: string[] = [];
    const provider = makeHqRelayProvider('fake', { url: () => 'http://synthetic', token: () => 'sim-token', capsuleBase: () => 'same-process',
      fetch: (async (input, init) => {
        const response = await relay.handle(new Request(input, init));
        if (!response.ok) refusals.push(await response.clone().text());
        return response;
      }) as typeof fetch, fallback: async () => null, restartWaitMs: 0, log: () => {} });
    const registry = new AgentRegistry();
    const port = agentRegistrySubagentPort(registry, {
      definition: { name: 'sim', systemPrompt: 'Complete the goal.' },
      provider: { ...provider, name: 'synthetic-relay', defaultModel: 'synthetic' },
      tools: [{ name: 'Read', description: 'Synthetic read', parameters: { type: 'object', properties: {} } }],
      dispatchTool: async () => 'synthetic',
    });
    const driver = createSubagentFleetDriver(port);
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'relay-workers.sqlite'));
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const host = { hostname: 'synthetic', cpus: 8, load1: 0, totalRamMb: 16384, freeRamMb: 16384 };
    const batchPolicy = loadFleetBatchPolicy();
    const progress: string[] = [];
    const started = Date.now();
    try {
      const run = await Promise.race([
        runFleetBatch({ goals: [{ id: 'goal', goal: 'Finish this task' }], kind: 'subagent', fleet, host, llmSlots: 1, spotHost: () => false,
          policy: { ...batchPolicy, pollMs: 10, room: { longPercent: 100, memoryFloorMb: 2048, memoryBodyMb: 1, checkSec: 0 } },
          remeasureHost: () => ({ ...host, freeRamMb: calls === 1 && !aborted ? 100 : 16384 }),
          onProgress: line => progress.push(line),
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`batch did not finish within 4 seconds: calls=${calls} aborted=${aborted} progress=${JSON.stringify(progress)} slots=${JSON.stringify(admission.snapshot())} refusals=${JSON.stringify(refusals)}`)), 4000)),
      ]);
      ok(progress.some(line => line.includes('memory: ')), 'memory stop reached the real fleet');
      deepStrictEqual(aborted, true, 'memory stop aborts the active relay request');
      deepStrictEqual(admission.snapshot().find(s => s.backend === 'fake')?.running, 0, 'the stopped relay turn is released');
      deepStrictEqual(run.envelopes.map(e => e.state), ['done'], 'the restarted body gets its turn');
      deepStrictEqual(calls, 2, 'one stopped turn and one restarted turn');
      ok(Date.now() - started < 4000, 'the relay turn is released within seconds');
      ctx.recorder.event('memory-stop-relay', { aborted, calls, states: run.envelopes.map(e => e.state), elapsedMs: Date.now() - started });
      return { ok: true };
    } finally { registry.abortAll(); store.close(); }
  }); },
}];
