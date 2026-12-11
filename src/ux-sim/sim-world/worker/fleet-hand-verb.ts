import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { HandMissionTurnRequest } from '../../../graph-runner/capability-providers/hand-mission.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HETERO-M1-VERB-ON-HAND-TAB-5';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Fleet hands execute a managed graph turn and collect its pregate verb output',
  async run(ctx) {
    const root = join(ctx.universeRoot, `hand-verb-${ctx.engine}-${ctx.seed}`);
    const units = join(root, 'units');
    mkdirSync(units, { recursive: true });
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(join(units, 'recipes.yaml'), '{}\n');
    copyFileSync(new URL('../../../../graphs/units/verbs/execute.yaml', import.meta.url), join(units, 'verb-execute.yaml'));
    const graph = join(root, 'pregate.yaml');
    writeFileSync(graph, `apiVersion: elanous.dev/graph/v2
graph:
  id: fleet-hand-pregate
  version: 1.0.0
  layer: flow
  purpose: Run a hand turn, then execute the pregate with its receipt
entry: hand
terminal: [done, failed]
nodes:
  - id: hand
    type: hand-mission
    with:
      task: $input.task
      maxRetries: 0
  - id: pregate
    type: execute
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence, undo] }
    with:
      prior: $hand.result
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - from: hand
    on: outcome
    map: { done: pregate, failed: failed, needs-human: failed, usage_limit: failed }
  - from: pregate
    on: outcome
    map: { done: done, failed: failed, rework: failed, needs-human: failed }
`);
    let elsCalls = 0;
    const turns: HandMissionTurnRequest[] = [];
    const now = () => new Date('2026-12-01T08:00:00Z');
    const store = new WorkerRegistryStore(':memory:', now);
    const fleet = createWorkerFleet({
      store,
      now,
      drivers: [createHandFleetDriver(async () => {
        elsCalls++;
        throw new Error('Hand graph job reached ELS');
      }, {
        hand: { now, driver: { executeTurn(request) {
          turns.push(request);
          const ref = { ts: now().toISOString(), sessionId: 'synthetic-session', turnId: 'synthetic-turn' };
          return { missionId: 'synthetic-mission', turnId: ref.turnId,
            events: [
              { ...ref, type: 'turn.started' },
              { ...ref, type: 'turn.terminal', status: 'completed', disposition: 'reusable' },
            ] };
        } } },
        runOptions: { quiet: true, routeGraphEvents: false, eventNow: now, deps: {
          root,
          inProcessHandlers: { 'ta-execute': async ({ input }) => {
            const prior = (input as { prior?: { receipt?: { verified?: boolean; missionId?: string } } }).prior;
            return prior?.receipt?.verified && prior.receipt.missionId === 'synthetic-mission'
              ? { ok: true, outcome: 'done', result: 'LIGHT_PASS', evidence: { head: 'synthetic-head' }, undo: 'none' }
              : { ok: false, outcome: 'failed', error: 'Pregate did not receive the verified hand receipt' };
          } },
        } },
      })],
    });
    const fail = (reason: string) => ({ ok: false as const, reason, diff: reason });
    try {
      const batch = await runFleetBatch({
        fleet, kind: 'hand', owner: 'OP', policy: loadFleetBatchPolicy(),
        host: { hostname: 'synthetic-worker', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 },
        goals: [{ id, goal: 'Run the fleet pregate' }],
        params: { graph, ws: 'synthetic-workspace', cwd: root },
        sleep: () => Bun.sleep(10),
      });
      const result = batch.envelopes[0];
      const run = result?.graph;
      ctx.recorder.event('fleet-hand-verb.pregate', { elsCalls, turns: turns.length, run });
      const output = run?.outputs.pregate as { result?: string; evidence?: { head?: string } } | undefined;
      const ok = elsCalls === 0 && isDeepStrictEqual(turns.map(turn => turn.nodeId), ['hand'])
        && turns[0]?.task.startsWith('Run the fleet pregate')
        && result?.state === 'done'
        && isDeepStrictEqual([run?.graphId, run?.path], ['fleet-hand-pregate', ['hand', 'pregate', 'done']])
        && run?.runId === turns[0].runId
        && output?.result === 'LIGHT_PASS' && output.evidence?.head === 'synthetic-head';
      return ok ? { ok: true } : fail(JSON.stringify({ result, turns, elsCalls }));
    } finally {
      store.close();
    }
  },
}];
