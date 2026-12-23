import { selfBreachTick, type FlowRead, type SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';
import { trainFlow } from '../supervisors/goal-tm-levers-suppress-when-main-red.js';
import { join } from 'node:path';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TM-LEVERS-SUPPRESS-WHEN-MAIN-RED',
  title: 'S5 holds order pin and stack rebind while main is red and resumes after recovery',
  async run(ctx) {
    const red = trainFlow(join(ctx.universeRoot, 'red')).flow;
    const flow = trainFlow(join(ctx.universeRoot, 'train'), 4).flow;
    if (!red || !flow) return { ok: false, diff: 'stage flow missing' };
    function tick(at: string, reading: FlowRead) {
      const calls: string[] = [];
      const device = (name: string, ok: boolean): SelfLever => ({
        pull() {
          calls.push(name);
          return { ok, why: ok ? 'applied' : 'no pin candidates' };
        },
      });
      const result = selfBreachTick({
        actor: 'TRAIN-MANAGER', stateRoot: ctx.universeRoot, now: new Date(at), flow: reading,
        levers: {
          'land-order-pin': device('pin', false),
          'land-repair-lane': device('repair', true),
          'land-stack-rebind': device('rebind', true),
        },
      });
      ctx.recorder.event('train.tick', { at, held: reading.held, calls, skipped: result.skipped });
      return calls.join(',');
    }

    // A successful repair ends the first tick. Replay during settlement so a missing
    // rebind guard can reach the last lever, then clear the hold on the same ledger.
    const first = tick('2026-12-18T06:40:00Z', red);
    const repeat = tick('2026-12-18T06:41:00Z', red);
    const recovered = tick('2026-12-18T06:42:00Z', flow);
    if (first !== 'repair' || repeat !== '' || recovered !== 'pin,rebind') {
      return { ok: false, diff: `Expected repair / idle / pin,rebind. Observed ${first} / ${repeat || 'idle'} / ${recovered}` };
    }
    return { ok: true };
  },
}];
