// GOAL-POST-LAND-CORE-64200-PROOF — memoryStop resumes on larger server while mass case is open
// Fake outside = the fleet's servers, batches and failure inbox (fleet-place-in-two-minutes).
// Real code = nodeRefill -> nodeHarvest -> nodePlace.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const STOP = 'memory: 900 MB free, under 2048 MB; this body held 9000 MB, the most';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-64200-PROOF',
    title: 'memoryStop resumes on larger server while mass case is open',
    async run(ctx) {
      const w = world(ctx.universeRoot, 'w', {
        goals: [
          { ...goal('G-MEM', 'placed', 'B1'), host: 'small', files: ['src/mem.ts'] },
          { ...goal('G-HELD', 'verified'), files: ['src/held.ts'] },
          { ...goal('G-UNREL', 'verified'), files: ['src/unrel.ts'] },
        ],
        batches: [batchRow('B1', ['G-MEM'], 'small')],
        hosts: ['small', 'large'],
      });
      w.seen.ended = ['B1'];
      const d = w.d('tick1', 1);
      Object.assign(d.ports, {
        batchHost: (h: string) => ({
          hostname: h,
          cpus: 16,
          load1: 1,
          totalRamMb: (h === 'large' ? 64 : 16) * 1024,
          freeRamMb: (h === 'large' ? 64 : 16) * 1000,
        }),
        resourceRoom: (_h: string, inflight: number) => ({
          cap: 2,
          left: Math.max(0, 2 - inflight),
          slots: 2,
        }),
        readBatch: (_: string, id: string) =>
          id === 'B1'
            ? JSON.stringify({
                plan: { slots: { slots: 1 } },
                envelopes: [
                  {
                    id: 'G-MEM',
                    state: 'stopped',
                    summary: STOP,
                    measurement: { rss_mb: 9000, body_mb: 6000, check_mb: 3000, minutes: 5 },
                  },
                ],
              })
            : null,
      });

      const inboxRoot = dirname(dirname(w.dir));
      writeFileSync(
        join(inboxRoot, 'failure-inbox.jsonl'),
        `${JSON.stringify({
          id: 'case-open',
          kind: 'other',
          ref: 'fleet:outcome',
          signature: 'fleet:reason:["incomplete merge","implement","capsule"]',
          line: 'incomplete merge',
          count: 10,
          submitted: +d.now,
          status: 'mass',
          mass: 'count',
          massAt: +d.now,
          fleetStage: 'implement',
          fleetBodyKind: 'capsule',
          fleetSources: [JSON.stringify(['B1', 'G-MEM']), JSON.stringify(['B1', 'G-HELD'])],
        })}\n`,
      );

      await nodeRefill(d);

      const goals = readLedger({ dir: w.dir }).goals;
      const launched = [...w.seen.launched];
      const memLaunched = launched.filter(x => x.endsWith(':G-MEM'));
      const unrelLaunched = launched.filter(x => x.endsWith(':G-UNREL'));
      const heldLaunched = launched.filter(x => x.endsWith(':G-HELD'));
      const memGoal = goals['G-MEM']!;
      const heldGoal = goals['G-HELD']!;

      const summary = {
        launched,
        memStatus: memGoal.status,
        memHost: memGoal.host ?? null,
        memAttempts: memGoal.attempts,
        memWait: memGoal.wait?.code ?? null,
        heldStatus: heldGoal.status,
        heldWait: heldGoal.wait?.code ?? null,
      };
      ctx.recorder.event('memory-stop-mass-case', summary);

      if (memLaunched.join(',') !== 'large:G-MEM') {
        return simWorldFailure('memoryStop goal must resume on the larger server despite open mass case', JSON.stringify(summary));
      }
      if (unrelLaunched.length !== 1) {
        return simWorldFailure('unrelated goal must still be placed alongside memoryStop goal', JSON.stringify(summary));
      }
      if (heldLaunched.length !== 0 || heldGoal.status !== 'verified' || heldGoal.wait?.code !== 'same-failure') {
        return simWorldFailure('non-memoryStop goal in open mass case must remain held by same-failure', JSON.stringify(summary));
      }
      if (memGoal.status !== 'placed' || memGoal.host !== 'large' || memGoal.attempts !== 0) {
        return simWorldFailure('memoryStop goal ledger state must show placed on large with 0 attempts', JSON.stringify(summary));
      }
      return { ok: true };
    },
  },
];
