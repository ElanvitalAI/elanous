import { readFileSync } from 'node:fs';
import { countSource } from '../../../../scripts/ratchets/llm-catalog-literals.js';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47025-PROOF',
  title: 'The landing tick requires a green receipt for the repaired doctor park-input head',
  async run(ctx) {
    const source = readFileSync(join(import.meta.dir, '../ops/doctor-audit-park-input.ts'), 'utf8');
    if (countSource(source) !== 0) return { ok: false, diff: 'Doctor replay hardcodes a model ID' };
    const oldHead = '785d64eb4f2780a4664fdf3853924bd04697bd35';
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 47025, head, title: 'Doctor audit park input', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/ux-sim/sim-world/ops/doctor-audit-park-input.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/kit/bottleneck-doctor/park-input.sim.test.ts'] };
    const cases = [
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'stale', stored: { ...receipt, head: oldHead }, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: receipt, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', stored: receipt, fail: 0, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-16T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && fixture.stored?.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => fixture.stored?.head === oldHead ? oldHead : null,
        focused: () => ({ pass: 1, fail: fixture.fail }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== fixture.action || decision?.cls !== fixture.cls) {
        return { ok: false, diff: JSON.stringify({ case: fixture.name, decision, error: result.error }) };
      }
      ctx.recorder.event('land.repair.admission', { case: fixture.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
