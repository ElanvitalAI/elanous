import { replay } from '../guardian/train-individual-host-slot-reserve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SLOT-RETURNS-ITS-ROOM',
  title: 'Every host returns its whole room after fan-out',
  async run(ctx) {
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed))
        failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const caps of [[4], [2, 2]]) {
      const run = await replay(ctx, caps, true, true);
      const name = caps.join('+');
      equal(`U1 ${name} eight cars entered the individual lane and landed`, [8, 8, 8, 8], [run.selected, run.landed, run.checksStarted, run.checksStartedAtFirstReturn]);
      equal(`U1 ${name} real shard dispatches`, 8, run.dispatches.length);
      for (const [i, cap] of caps.entries()) {
        const host = `spot-${i}`;
        const room = run.room[i]!;
        equal(`C1 ${name} ${host} whole room reacquired and returned`, [host, cap, cap, 0], [room.host, room.acquired, room.held, room.afterRelease]);
        equal(`E1 ${name} ${host} peak during fan-out`, cap, run.peak[host]);
        equal(`U1 ${name} ${host} room after shipped lane`, [cap, 0], [room.acquired, room.afterRelease]);
      }
      ctx.recorder.event('slot.room.returned', { caps, run });
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
