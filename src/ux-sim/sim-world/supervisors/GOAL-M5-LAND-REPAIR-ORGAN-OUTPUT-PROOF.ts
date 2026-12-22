import { formLandRepairUnits, readAttempts, readTried, recordStartedUnits } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

// Generation 0 started a body that produced no commit (the PR head never moved). Without a body shift the pr@head stays
// «tried» forever, so generation 1 never exists. With form.body_shift_max it forms once more, avoiding generation 0's host.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-LAND-REPAIR-ORGAN-OUTPUT-PROOF',
  title: 'A land-repair generation with no output hands the same PR to a second generation on another body',
  async run(ctx) {
    const root = ctx.universeRoot;
    const spec = loadOrgans().find(o => o.name === 'land-repair')?.spec;
    if (!spec) return { ok: false, diff: 'Missing land-repair organ specification' };
    const head = 'a'.repeat(40);
    const t = (min: number) => new Date(Date.parse('2026-12-22T10:00:00Z') + min * 60_000);
    const form = (now: Date) => formLandRepairUnits(spec, now, {
      rows: () => [{ pr: 77, head, at: '2026-12-22T09:55:00Z', cls: 'review-must-fix', why: 'review failed', nextOwner: null }],
      laneTouched: () => new Set(), tried: () => readTried(root, 'land-repair'), attempts: () => readAttempts(root, 'land-repair'),
      greenReceipt: () => null, needsNewHead: () => true,
      pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
    });
    const start = (now: Date, host: string) => recordStartedUnits(root, 'land-repair', new Map([['77', head]]), () => {})(
      { type: 'node.started', at: now.toISOString(), node: '77', placement: { host } });
    const progress = spec.form.repairProgressMin ?? 0;
    const gen0 = await form(t(0));
    start(t(0), 'host-a');
    const early = await form(t(Math.max(0, progress - 1)));
    const gen1 = await form(t(progress + 1));
    start(t(progress + 1), 'host-b');
    const gen2 = await form(t(2 * progress + 3));
    const actual = { gen0: gen0.units.map(u => u.id), early: early.units.length, gen1: gen1.units.map(u => [u.id, u.avoidHosts]),
      gen2: gen2.units.length };
    const expected = { gen0: ['77'], early: 0, gen1: [['77', ['host-a']]], gen2: 0 };
    ctx.recorder.event('land-repair-output', actual);
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, actual }) };
  },
}];
