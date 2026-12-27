import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { recordGreen } from '../../../land-graph/train/main-red-state.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-CHECK-PERIOD-AND-LIMIT-SPLIT',
  title: 'Main check cadence and timeout are independent',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'main-check');
    const head = 'a'.repeat(40);
    let now = new Date('2026-12-22T00:00:00Z');
    const calls: { at: string; limit: number }[] = [];
    const verifier = {
      ready: () => true, clock: () => now,
      gate: { tip: () => head, measured: async () => recordGreen(root, head, now) },
      check: async (_head: string, limit: number) => { calls.push({ at: now.toISOString(), limit }); return { rc: 0, out: '' }; },
    } as unknown as MainVerifier;
    const set = async (key: string, value: number) => {
      const result = await setOpsValue({ key: `main-red.yaml#${key}`, value, by: 'OP', why: 'synthetic verification' }, { stateRoot: root });
      if (!result.ok) throw Error(`Cannot set ${key}: ${JSON.stringify(result)}`);
    };
    await set('period_min', 5);
    await set('check_limit_min', 8);
    recordGreen(root, head, now);
    now = new Date('2026-12-22T00:04:59Z');
    await refreshMain(root, verifier);
    now = new Date('2026-12-22T00:05:00Z');
    await refreshMain(root, verifier);
    await set('check_limit_min', 12);
    now = new Date('2026-12-22T00:09:59Z');
    await refreshMain(root, verifier);
    now = new Date('2026-12-22T00:10:00Z');
    await refreshMain(root, verifier);
    await set('period_min', 2);
    now = new Date('2026-12-22T00:11:59Z');
    await refreshMain(root, verifier);
    now = new Date('2026-12-22T00:12:00Z');
    await refreshMain(root, verifier);
    ctx.recorder.event('checks', { calls });
    const observed = JSON.stringify(calls);
    const expected = '[{"at":"2026-12-22T00:05:00.000Z","limit":480000},{"at":"2026-12-22T00:10:00.000Z","limit":720000},{"at":"2026-12-22T00:12:00.000Z","limit":720000}]';
    return observed === expected ? { ok: true } : { ok: false, diff: `Expected ${expected}; got ${observed}` };
  },
}];
