// REPAIR-PARKED-HEAD-READS-PARK — a parked line whose memo head differs from its park head requeues from the repaired result.
// The queue file lives under ctx.universeRoot. Expected strings are independent literals, never values read back from the product.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileQueueStore, reconcileRepairQueue, repairParkedHead, type RepairQueueUpdate } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MEMO = '1111111111111111111111111111111111111111';
const PARK = '2222222222222222222222222222222222222222';
const NEXT = '3333333333333333333333333333333333333333';
const TAIL = '4444444444444444444444444444444444444444';
const BARE = '5555555555555555555555555555555555555555';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REPAIR-PARKED-HEAD-READS-PARK',
    title: 'Parked rows whose memo head differs from the park head requeue from the repaired result',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'land-graph', 'train');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'hq-lane.queue');
      const parked = `43723|head=${MEMO} receipt=43723-old · parked: repair-lane head=${PARK} (conflict)`;
      const unrepairable = `43724|parked: repair-lane unrepairable: semantic conflict head=${TAIL}`;
      const bare = `43725|head=${BARE} receipt=43725-old`;
      writeFileSync(file, `${parked}\n${unrepairable}\n${bare}\n`);
      writeFileSync(`${file}.lk`, '');

      const queue = fileQueueStore(file);
      const readPark = repairParkedHead(`head=${MEMO} receipt=43723-old · parked: repair-lane head=${PARK} (conflict)`);
      const readTail = repairParkedHead(`parked: repair-lane unrepairable: semantic conflict head=${TAIL}`);
      const readBare = repairParkedHead(`head=${BARE} receipt=43725-old`);
      const update: RepairQueueUpdate = { pr: 43723, kind: 'repaired', oldHead: PARK, newHead: NEXT };
      const requeued = reconcileRepairQueue(queue, [update]);
      const after = readFileSync(file, 'utf8');

      const expectedPark = PARK;
      const expectedTail = TAIL;
      const expectedBare = BARE;
      const expectedCount = 1;
      const expectedLine = `43723|head=${MEMO} receipt=43723-old · requeued: repaired head=${NEXT}`;
      const mismatches: string[] = [];
      if (readPark !== expectedPark) mismatches.push(`park head read ${readPark} !== ${expectedPark}`);
      if (readTail !== expectedTail) mismatches.push(`tail head read ${readTail} !== ${expectedTail}`);
      if (readBare !== expectedBare) mismatches.push(`bare head read ${readBare} !== ${expectedBare}`);
      if (requeued !== expectedCount) mismatches.push(`requeued ${requeued} !== ${expectedCount}`);
      if (!after.split('\n').includes(expectedLine)) mismatches.push(`missing repaired line ${expectedLine}`);
      if (!after.includes(unrepairable)) mismatches.push('unrepairable line was rewritten');
      if (!after.includes(bare)) mismatches.push('bare line was rewritten');

      ctx.recorder.event('repair-parked-head', {
        readPark, readTail, readBare, requeued, after, mismatches: mismatches.length,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: mismatches.length === 0 ? 4 : 0, hints: 0, calls: 1, costUsd: 0, timeMs: 0 });
      if (mismatches.length > 0) return simWorldFailure(mismatches.join('; '));
      return { ok: true };
    },
  },
];
