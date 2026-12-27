import { join } from 'node:path';
import { readHqCauses, runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-OVERLOAD-CAUSE-UNKNOWN',
  title: 'HQ overload opens cause-search cell on second tick with latest measured CPU contributors',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hq');
    const snapshots = [
      ' 10 1 120 alpha worker\n 11 1 310 beta worker\n 12 1 220 gamma worker\n 13 1 20 delta worker\n 14 1 90 alpha worker\n',
      ' 10 1 400 delta worker\n 11 1 100 beta worker\n 12 1 250 gamma worker\n 13 1 30 alpha worker\n',
    ];
    const expected = ['busiest beta worker 3.1, gamma worker 2.2, alpha worker 2.1', 'busiest delta worker 4.0, gamma worker 2.5, beta worker 1.0'];
    const posts: string[][] = [];
    for (let n = 0; n < 2; n++) {
      let top: string[] = [];
      posts.length = 0;
      const row = await runCeoTick({ root, nowMs: Date.parse('2026-12-23T00:00:00Z') + n * 900000, version: '0.4.24',
        ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 50 } }), loadPerCpu: () => 3,
          hqCauses: m => readHqCauses(m, [], { hqRoot: root, ps: () => snapshots[n]!, onTop: t => { top = t; } }), hqTop: () => top },
        door: argv => { posts.push([...argv]); ctx.recorder.seam('op-mandate.door', { argv }, { rc: 0, out: 'ok' }); return { rc: 0, out: 'ok' }; },
      });
      const overload = [row.heal, ...(row.also ?? [])].find(h => h?.symptom === 'hq-overload');
      const cells = posts.filter(p => p[0] === 'release' && p[2] === 'add').map(p => p[3]);
      const bodies = posts.map(p => p[p.indexOf('--body') + 1] ?? '').join('\n');
      if (n === 0) {
        if (overload?.search !== 'cause-search:hq-overload' || overload.held !== 'first-sight' || !overload.argv.join(' ').includes(expected[0]!) || cells.length > 0)
          return { ok: false, diff: `tick 0: expected first-sight cause-search with ${expected[0]}, got ${JSON.stringify({ overload, cells })}` };
        if (overload.orders?.length)
          return { ok: false, diff: `tick 0: expected no orders on first-sight hold, got ${JSON.stringify(overload.orders)}` };
      } else {
        if (overload?.search !== 'cause-search:hq-overload' || overload.held || !cells.includes('HQ-OVERLOAD-CAUSE-UNKNOWN') || !bodies.includes(expected[1]!) || bodies.includes(expected[0]!))
          return { ok: false, diff: `tick 1: expected HQ-OVERLOAD-CAUSE-UNKNOWN cell with ${expected[1]} (not ${expected[0]}), got ${JSON.stringify({ overload, cells, bodies })}` };
        const orders = overload.orders ?? [];
        if (!orders.length || orders.some(o => o.cause === 'unobserved') || !orders.some(o => o.cause === 'measured-cpu') || orders.some(o => o.held || o.failed)
          || !orders.some(o => o.argv.join(' ').includes(expected[1]!) && !o.argv.join(' ').includes(expected[0]!)))
          return { ok: false, diff: `tick 1: expected measured-cpu order with ${expected[1]} and zero unobserved causes, got ${JSON.stringify(orders)}` };
      }
    }
    return { ok: true };
  },
}];
