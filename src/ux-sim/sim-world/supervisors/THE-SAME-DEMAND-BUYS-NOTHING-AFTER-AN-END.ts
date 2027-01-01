import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { busy, pool } from './A-WAITING-GOAL-HOLDS-ONLY-THE-SPOTS-IT-NEEDS.js';

/** 1 January: the buying side counted goals that had a free seat and 236 checks of which one waited for a machine. It wanted 30 spots beside 22 that were
 *  a third busy, so each end would have been bought back. The shipped guardian graph runs whole over the pool of the sister scene. */
const LANE = 'background: another job of its lane waits';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'THE-SAME-DEMAND-BUYS-NOTHING-AFTER-AN-END',
  title: 'Right after a spot has ended, the same waiting work buys no new one; work that needs a machine still does',
  async run(ctx) {
    const wrong: string[] = [];
    const play = async (what: string, spots: Parameters<typeof pool>[1], o: Parameters<typeof pool>[2], rounds: number, want: unknown) => {
      const p = pool(join(ctx.universeRoot, what.replace(/\W+/g, '-')), spots, o);
      try {
        const ended: string[] = []; let bought = 0;
        for (let i = 0; i < rounds; i++) { const r = await p.round(i ? 10 : 0); ended.push(...r.ended); bought += r.bought; }
        const got = { ended, bought };
        ctx.recorder.event(what, got);
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      } catch (error) { wrong.push(`${what}: ${String(error)}`); } finally { p.done(); }
    };
    const spots = [...busy(10), { idleH: 2.2 }];
    await play('14 goals, 56 free seats: one ends and none is bought in the next hour', spots, { goals: 14, seats: 56 }, 6, { ended: ['10'], bought: 0 });
    await play('236 checks in the line, none waits for a machine: the same', spots, { seats: 20, line: 236, checks: Array.from({ length: 60 }, () => LANE) }, 6, { ended: ['10'], bought: 0 });
    await play('5 goals and no free seat: two machines are bought', busy(10), { goals: 5, seats: 0 }, 1, { ended: [], bought: 2 });
    await play('5 of 236 checks wait for room: two machines are bought', busy(10), { seats: 20, line: 236, checks: Array.from({ length: 60 }, (_, i) => i < 5 ? 'no lane room' : LANE) }, 1, { ended: [], bought: 2 });
    return wrong.length ? { ok: false, reason: 'what was bought did not follow the need', diff: wrong.join(' | ') } : { ok: true };
  },
}];
