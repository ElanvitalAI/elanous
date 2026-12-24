import { replay } from './train-individual-host-slot-reserve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-HOST-SLOTS-ARE-ALL-BACK',
  title: 'Every host returns all its slots after fan-out and a throw',
  async run(ctx) {
    const failures: string[] = [];
    const equal = (label: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed))
        failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    for (const caps of [[4], [2, 2]]) {
      const run = await replay(ctx, caps, true, true);
      const name = caps.join('+');
      equal(`U1 ${name} eight cars finish through the individual lane and real shards`, [8, 8, 8, 8, 8], [run.selected, run.landed, run.dispatches.length, run.checksStarted, run.checksStartedAtFirstReturn]);
      for (const [i, cap] of caps.entries()) {
        const host = `spot-${i}`, room = run.room[i]!, thrown = run.throws[i]!;
        equal(`C1 ${name} ${host} full room returns and one more is refused`, [host, cap, cap, false, 0], [room.host, room.acquired, room.held, room.extraAccepted, room.afterRelease]);
        equal(`E1 ${name} ${host} throwing shard returns its slot`, [host, host, 'simulated check failure', cap, 0], [thrown.host, thrown.dispatched, thrown.thrown, thrown.acquired, thrown.afterRelease]);
        equal(`U1 ${name} ${host} measured capacity is reached and restored`, [cap, cap, 0], [run.peak[host], room.acquired, room.afterRelease]);
      }
      ctx.recorder.event('slot.room.returned', { caps, run });
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
