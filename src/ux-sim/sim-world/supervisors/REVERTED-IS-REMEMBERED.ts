// REVERTED-IS-REMEMBERED: two of the three trials of 0.75 -> 0.8 on 12-22 and 12-23 were read after their time. The number had fallen, and still the
// council did not count them as failures. The real `tune` runs; made by the scene: the stage numbers and the clock.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tune } from '../../../kit/flow-council/levers.js';
import { MINUTE } from '../../../kit/pipeline-council/index.js';
import type { SimWorldScenario } from '../types.js';

const HEADROOM = 'pregate-host-spread.yaml#spread.local_headroom_max', SLOTS = 'stage-slots.yaml#stages.test.remote_lane.unmeasured_slots_per_host';
const PERIOD = 30 * MINUTE, HOUR = 60 * MINUTE;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVERTED-IS-REMEMBERED',
  title: 'A trial that was read late and did not better the number is a failure, one that did better is none',
  async run({ universeRoot, recorder }) {
    const start = Date.now();
    const house = async (name: string) => {
      const root = join(universeRoot, name), put = (file: string, text: string) => writeFileSync(join(root, file), text);
      for (const d of ['flow-council', 'stage-capacity', 'cos/council']) mkdirSync(join(root, d), { recursive: true });
      const meet = async (now: number, value: number | null) => {
        put('stage-capacity/latest.json', JSON.stringify({ at: new Date(now).toISOString(), aux: {}, verdict: { front: 'pregate' }, stages: [
          { id: 'pregate', owner: 'GATE-DESK', red: true, value, queue: 23, target: 50, room: 0 }, { id: 'land', owner: 'TRAIN-MANAGER', red: false, value: 60, queue: 0, target: 50, room: 9 }] }));
        const r = await tune(root, now, PERIOD, () => {}, undefined, { stage: 'pregate' }) as { status: string; key?: string };
        return r.key ? `${r.status} ${r.key}` : r.status;
      };
      return { root, meet };
    };
    // A trial that is read only after its time ran out: the number fell, so it counts as a failure and the next lever is taken; that one fails too.
    const late = await house('late');
    const first = await late.meet(start, 17), after = await late.meet(start + 2 * HOUR, 12), next = await late.meet(start + 2 * HOUR + PERIOD, 12);
    const missed = (JSON.parse(readFileSync(join(late.root, 'flow-council/recipes.json'), 'utf8')) as { misses: Record<string, string[]> }).misses.pregate;
    // Better after all, and read late: no failure.
    const good = await house('good'); await good.meet(start, 17); const better = await good.meet(start + 2 * HOUR, 30);
    const got = { late: [first, after, next], missed, better }, want = { late: [`applied ${SLOTS}`, `applied ${HEADROOM}`, 'bounded'], missed: [SLOTS, HEADROOM], better: 'expired' };
    recorder.event('reverted-is-remembered', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The council forgot or misread a set-back', diff: JSON.stringify(Object.keys(want).filter(k => JSON.stringify(got[k as keyof typeof got]) !== JSON.stringify(want[k as keyof typeof want])).map(k => ({ [k]: got[k as keyof typeof got] }))) };
  },
}];
