// JUDGE-SIGN-CAP-RACE-LOCK-FU — overlapping runTick executions share the last hourly sign slot.
// Real path: runTick → trySign → checklist write against a file-backed memory in ctx.universeRoot.
// Expected values are independent literals (the 500/h ceiling of judge-sign), never read back from the product.
import { join } from 'node:path';
import { world } from '../supervisors/GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CEILING = 500;
const START = Date.parse('2026-12-20T12:00:00Z'); // the world's virtual clock at tick one

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUPERVISORS-JUDGE-SIGN-CAP-RACE-LOCK-FU',
    title: 'Overlapping runTick executions cannot exceed the hourly signing cap by one',
    async run(ctx) {
      const w = world(join(ctx.universeRoot, 'overlap'), 2, 0);
      const [first, second] = [...w.cells.values()];
      // One slot left in the rolling hour: CEILING - 1 signs already happened.
      w.memory.writeState({ ...w.memory.readState(), signTimes: Array<number>(CEILING - 1).fill(START) });

      const [a, b] = await Promise.all([w.tick({}, [first!]), w.tick({}, [second!])]);
      const signed = a.signed.length + b.signed.length;
      const times = w.memory.readState().signTimes?.length;
      ctx.recorder.event('judge.overlap', { writes: w.writes, signed, times });
      if (w.metrics().peak !== 2) return simWorldFailure('The two ticks did not overlap, so the race was not exercised');
      if (w.writes.length !== 1 || signed !== 1)
        return simWorldFailure(`Expected exactly one sign for the last slot, got writes=${w.writes.length} signed=${signed}`);
      if (times !== CEILING) return simWorldFailure(`Expected ${CEILING} signs in the rolling hour, got ${times}`);

      // The cap stays shut for a later tick in the same hour.
      const loser = [first!, second!].find(c => !w.writes.includes(c.id))!;
      const later = await w.tick({}, [loser]);
      if (later.signed.length !== 0 || w.writes.length !== 1 || w.memory.readState().signTimes?.length !== CEILING)
        return simWorldFailure('A later tick signed past the hourly ceiling');
      ctx.recorder.event('judge.cap-held', { loser: loser.id });
      return { ok: true };
    },
  },
];
