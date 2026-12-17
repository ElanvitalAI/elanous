import { join } from 'node:path';
import { runElanSimFile, runElanSimScene, scenesDir } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function runCase(ctx: SimWorldScenarioContext, hands: number, cells: number, refill = false) {
  const parsed = parseElanSimScene(JSON.stringify({
    schema: 'elan-sim-scene@1', id: 'DSP-SYNTHETIC', agent: 'dsp', start: '2026-12-12T00:00:00Z', tick_min: 10,
    world: {
      hands: Array.from({ length: hands }, (_, i) => ({ seat: `HAND-${i}`, state: 'idle' })),
      cells: Array.from({ length: cells }, (_, i) => ({ id: `READY-${i}`, title: 'Ready', status: 'yellow', priority: 'P1', paths: refill && i === 2 ? ['src/kit/example/refill.ts'] : [] })),
      mainPaths: refill ? ['src/kit/example/refill.ts', 'src/kit/example/refill.test.ts'] : [],
    },
    ticks: [{}],
    expect: [{ kind: 'acted', row: 'supply-refill' }],
  }));
  if (!parsed.scene) throw new Error(parsed.errors.join('; '));
  return runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BIND-DSP',
  title: 'DSP assignment, reclamation, and supply refill',
  async run(ctx) {
    const zero = await runCase(ctx, 0, 1);
    const { receipt: one, errors } = await runElanSimFile(
      join(scenesDir('dsp'), 'ELAN-SIM-BIND-DSP.yaml'), 'dsp', { universeRoot: ctx.universeRoot },
    );
    if (!one) return { ok: false, diff: errors.join('; ') };
    const two = await runCase(ctx, 2, 3, true);
    const events = (receipt: typeof one, tick: number, row: string) => receipt.ticks[tick - 1]?.events.filter(e => e.row === row) ?? [];
    const detail = (receipt: typeof one) => events(receipt, 1, 'supply-refill')[0]?.detail;
    ctx.recorder.event('dsp.checked', { zero, one, two });
    if ([zero, one, two].some(r => r.verdict !== 'pass')) return { ok: false, diff: 'DSP receipt did not pass' };
    if (zero.ticks[0]?.events.filter(e => e.kind === 'card').length !== 1) return { ok: false, diff: 'No idle hands must raise exactly one card' };
    if (events(zero, 1, 'assign').length !== 0 || !detail(zero)?.startsWith('ready=1;')) return { ok: false, diff: 'No hand must leave one ready cell unassigned' };
    if (events(one, 1, 'assign').length !== 1 || events(one, 1, 'supply-refill').length !== 1 || detail(one) !== 'ready=0; exhausted') return { ok: false, diff: 'One idle hand and one ready cell must assign once, leave ready zero, and run one refill' };
    if (events(two, 1, 'assign').length !== 2 || detail(two) !== 'ready=1; partial'
      || events(two, 1, 'refill-injected').map(event => event.detail).join(',') !== 'READY-2') {
      return { ok: false, diff: 'Two idle hands and three ready cells must assign twice and inject the remaining cell' };
    }
    if (events(one, 1, 'wake')[0]?.detail !== 'READY-0@HAND-0'
      || !one.ticks[0]?.events.some(event => event.kind === 'mail' && event.to === 'HAND-0')) {
      return { ok: false, diff: 'Assignment must send mail and wake the paired hand' };
    }
    if (events(one, 2, 'claim-for').length !== 1 || events(one, 2, 'claim-for')[0]?.detail !== 'READY-0@HAND-0'
      || events(one, 2, 'supply-refill')[0]?.detail !== 'ready=0; exhausted'
      || events(one, 3, 'unclaim').length !== 1 || events(one, 3, 'unclaim')[0]?.detail !== 'READY-0@HAND-0'
      || events(one, 3, 'supply-refill')[0]?.detail !== 'ready=1; exhausted') return { ok: false, diff: 'Untaken assignment must be claimed and then reclaimed' };
    return { ok: true };
  },
}];
