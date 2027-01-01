// FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE — Verify full host-slot capacity can be reacquired and released after fan-out
import { replay } from './train-individual-host-slot-reserve.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE',
    title: 'Verify full host-slot capacity can be reacquired and released after fan-out',
    async run(ctx) {
      const failures: string[] = [];
      const equal = (label: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed))
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };

      const configs: readonly (readonly number[])[] = [[4], [2, 2], [1, 7]];
      let totalTasks = 0;
      let totalCompleted = 0;

      for (const caps of configs) {
        const run = await replay(ctx, caps, true, true);
        const name = caps.join('+');
        totalTasks += 8;
        totalCompleted += run.landed;

        // U1: All 8 cars fan out through individualLane + runShard and land.
        equal(
          `U1 ${name} fan-out completes all 8 cars through real shards`,
          [8, 8, 8, 8, 8],
          [run.selected, run.landed, run.dispatches.length, run.checksStarted, run.checksStartedAtFirstReturn],
        );
        equal(`U1 ${name} reservations inFlight zero after fan-out`, caps.map(() => 0), run.reservationsAfter);

        // C1: Confirm each host's full capacity can be reacquired and released through the actual reservation object.
        for (const [i, cap] of caps.entries()) {
          const host = `spot-${i}`;
          const room = run.room[i];
          const thrown = run.throws[i];
          equal(`C1 ${name} ${host} peak matches measured capacity`, cap, run.peak[host]);
          equal(
            `C1 ${name} ${host} full capacity reacquired, extra refused, and released to zero`,
            [host, cap, cap, false, 0],
            room ? [room.host, room.acquired, room.held, room.extraAccepted, room.afterRelease] : null,
          );
          equal(
            `C1 ${name} ${host} throwing shard releases slot so full capacity is reacquirable`,
            [host, host, 'simulated check failure', cap, 0],
            thrown ? [thrown.host, thrown.dispatched, thrown.thrown, thrown.acquired, thrown.afterRelease] : null,
          );
        }

        // Keep the original replay and its checks pinned; exercise a separate marker-aware cached sample.
        const marked = await replay(ctx, caps, true, true, true);
        equal(`U1 ${name} marker-aware shards dispatch with a reservation`, 8, marked.reservationAtDispatch.filter(n => n > 0).length);
        equal(`U1 ${name} marker-aware fan-out completes`, [8, 8, 8], [marked.selected, marked.landed, marked.dispatches.length]);
        for (const [i, cap] of caps.entries()) {
          const host = `spot-${i}`;
          const room = marked.room[i];
          const thrown = marked.throws[i];
          equal(`C1 ${name} ${host} after fan-out: full capacity held, extra refused, released`,
            [host, cap, cap, false, 0], room ? [room.host, room.acquired, room.held, room.extraAccepted, room.afterRelease] : null);
          equal(`C1 ${name} ${host} throwing shard: reservation held at dispatch, full capacity held, extra refused, released`,
            [host, host, 'simulated check failure', true, cap, cap, false, 0],
            thrown ? [thrown.host, thrown.dispatched, thrown.thrown, thrown.atDispatch > 0, thrown.acquired, thrown.held, thrown.extraAccepted, thrown.afterRelease] : null);
        }
        ctx.recorder.event('fu-edge.host-slot-reacquire', { caps, run, marked });
      }

      ctx.recorder.event('simkit.metric', { tasks: totalTasks, completed: totalCompleted, hints: 0, calls: configs.length });
      if (failures.length) {
        const msg = failures.join('\u2028');
        return simWorldFailure(msg, msg);
      }
      return { ok: true };
    },
  },
];
