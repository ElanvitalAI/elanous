// SCENE-AUTHOR-021535A53DB15F411AE8832C-REST-REMAINING — FU-MAIN-B519BDB798B4D7DFA51D read-failure fix and running-batch foreign-owner serialization
import { join } from 'node:path';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { batchFileDoor } from '../../../worker/fleet-file-lanes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILE = 'src/shared.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SCENE-AUTHOR-021535A53DB15F411AE8832C-REST-REMAINING',
    title: 'FU-MAIN-B519BDB798B4D7DFA51D read-failure fix and running-batch foreign-owner serialization',
    async run(ctx) {
      const errors: string[] = [];
      const check = (part: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed)) {
          errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        }
      };

      // 1. Verify #55890 read-failure fix through batchFileDoor + runFleetBatch.
      const readRoot = join(ctx.universeRoot, 'read-failure');
      let readable = false;
      const readDoor = batchFileDoor(readRoot, () => {
        if (!readable) throw Error('synthetic read failure');
        return [];
      });
      check('E1 snapshot read failure (repair)', 'waiting for open PR files', readDoor.snapshot()({ files: [FILE], pr: 17 }));
      check('E1 snapshot read failure (new)', 'waiting for open PR files', readDoor.snapshot()({ files: [FILE] }));

      const spawned: string[] = [];
      const policy = loadFleetBatchPolicy();
      const runRepair = () =>
        runFleetBatch({
          goals: [{ id: 'repair', goal: 'repair', files: [FILE], pr: 17 }],
          kind: 'subagent',
          owner: 'sim',
          host: { hostname: 'sim-worker', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 },
          policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, maxMin: 0 } },
          fileDoor: readDoor,
          fleet: {
            spawn: async ({ goal }: { goal: string }) => {
              spawned.push(goal);
              throw Error('synthetic spawn');
            },
            collect: async () => null,
            stop: async () => ({ ok: true }),
          },
        } as unknown as RunFleetBatchInput);

      const onReadFail = (await runRepair()).envelopes[0]!;
      check('E1 batch state on read failure', 'refused', onReadFail.state);
      check('E1 batch summary includes read failure', true, onReadFail.summary.includes('synthetic read failure'));
      check('E1 no worker spawned on read failure', [], spawned);

      readable = true;
      const onRecover = (await runRepair()).envelopes[0]!;
      check('E1 batch proceeds after read recovery', true, onRecover.summary.includes('synthetic spawn'));
      check('E1 spawned after read recovery', ['repair'], spawned);

      const lock = await batchFileDoor(readRoot, () => []).enter([{ files: [FILE] }]);
      if (typeof lock !== 'function') {
        return simWorldFailure(`E1 expected lock release function, observed ${String(lock)}`, String(lock));
      }
      try {
        const held = (await runRepair()).envelopes[0]!;
        check('E1 running batch blocks repair', 'refused', held.state);
        check('E1 running batch reason', true, held.summary.includes('running batch'));
      } finally {
        lock();
      }
      const afterRelease = (await runRepair()).envelopes[0]!;
      check('E1 batch proceeds after lock release', true, afterRelease.summary.includes('synthetic spawn'));
      check('E1 spawned count after release', ['repair', 'repair'], spawned);

      ctx.recorder.event('read-failure-proof', { passed: errors.length === 0, errors });

      // 2. Verify #51576 / #55890 foreign-owner policy: open PR #18 blocks new work,
      //    does not block repair PR #17, and a running batch blocks foreign repair PR #18.
      const foreignRoot = join(ctx.universeRoot, 'foreign-owner');
      const foreignDoor = batchFileDoor(foreignRoot, () => [{ number: 18, state: 'OPEN', files: [{ path: FILE }] }]);
      check('C1 repair snapshot ignores open PR #18', undefined, foreignDoor.snapshot()({ files: [FILE], pr: 17 }) ?? undefined);
      check('C1 new work snapshot blocked by open PR #18', 'src/shared.ts · open PR #18', foreignDoor.snapshot()({ files: [FILE] }));

      const releaseRepair17 = await foreignDoor.enter([{ files: [FILE], pr: 17 }]);
      check('C1 repair PR #17 enters while PR #18 is open', 'function', typeof releaseRepair17);
      if (typeof releaseRepair17 === 'function') {
        try {
          check('C1 same PR #17 blocked while running', 'PR #17 · running batch', await foreignDoor.enter([{ files: [FILE], pr: 17 }]));
          check(
            'C1 foreign repair PR #18 blocked while PR #17 runs',
            'src/shared.ts · running batch',
            await foreignDoor.enter([{ files: [FILE], pr: 18 }]),
          );
        } finally {
          releaseRepair17();
        }
      }
      const releaseRepair18 = await foreignDoor.enter([{ files: [FILE], pr: 18 }]);
      check('C1 foreign repair PR #18 enters after PR #17 releases', 'function', typeof releaseRepair18);
      if (typeof releaseRepair18 === 'function') releaseRepair18();

      ctx.recorder.event('foreign-owner-repair', { passed: errors.length === 0, errors });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: errors.length === 0 ? 2 : 0, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
      if (errors.length > 0) {
        const msg = errors.join(' | ');
        return simWorldFailure(msg, msg);
      }

      return { ok: true };
    },
  },
];
