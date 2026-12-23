// GOAL-ONE-50351-PROOF — Idle usable host is not excluded when a new queue starts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { costOrder } from '../../../kit/flow-council/cost-order.js';
import { tune } from '../../../kit/flow-council/levers.js';
import { MINUTE } from '../../../kit/pipeline-council/index.js';
import { loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50351-PROOF',
    title: 'Idle usable host is not excluded when a new queue starts',
    async run(ctx) {
      const root = ctx.universeRoot;
      const dir = join(root, 'loop-agents/fleet-conductor');
      for (const name of ['loop-agents/fleet-conductor', 'flow-council', 'stage-capacity', 'spot-workers', 'land-graph']) {
        mkdirSync(join(root, name), { recursive: true });
      }
      const host = 'paid-fixture';
      const period = 30 * MINUTE;
      const base = Date.parse('2026-12-23T00:00:00Z');
      const at = (ms: number) => new Date(base + ms).toISOString();
      const put = (rel: string, data: unknown) => writeFileSync(join(root, rel), JSON.stringify(data));
      const policy = loadFleetConductorPolicy();
      const offer = loadSpotPolicy(undefined, root).offers.find(o => o.market === 'spot')!;
      put('spot-workers/fleet.json', { workers: [{ ...offer, host, market: 'spot', state: 'ready', launchedAt: at(-2 * period), hourlyUsd: 2 }] });
      put('loop-agents/fleet-conductor/ledger.json', { goals: {}, batches: {} });
      const ports = { hosts: () => [host], bodyDoor: () => true } as unknown as ConductorPorts;

      async function tick(offsetMs: number, implQueue: number, pregateQueue: number) {
        const now = base + offsetMs;
        put('stage-capacity/latest.json', {
          at: at(offsetMs),
          aux: {},
          verdict: {},
          stages: [{ id: 'impl', queue: implQueue }, { id: 'pregate', queue: pregateQueue }],
        });
        put('spot-workers/facts.json', { at: at(offsetMs), load: { [host]: 0 }, leases: [], desk: {}, placed: {} });
        await tune(root, now, period, undefined, {
          res: root,
          fleet: { dir, now: new Date(now), policy, ports, runId: `sim-${offsetMs}` },
          watch: () => true,
        });
        return costOrder(root, new Date(now))?.usable;
      }

      // Tick 0: host becomes idle with no queue waiting.
      await tick(0, 0, 0);
      // Tick 1 (after one full period idle, still no queue -> new queue arrives at `period`):
      // host must still be usable because the queue just started at `period`.
      const onNewQueue = await tick(period, 1, 1);
      // Tick 2 (after another full period while queue waited):
      // host has now sat idle through a whole period while work waited, so it is excluded.
      const afterWaitPeriod = await tick(2 * period, 1, 1);

      const got = { onNewQueue, afterWaitPeriod };
      const want = { onNewQueue: { impl: [host], pregate: [host] }, afterWaitPeriod: { impl: [], pregate: [] } };
      ctx.recorder.event('goal-one-50351-proof', got);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        return simWorldFailure('usable host excluded on new queue or kept after wait period', JSON.stringify({ got, want }));
      }
      return { ok: true };
    },
  },
];
