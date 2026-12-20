import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { loadActDoors } from '../../../kit/elan-organ/act-doors.js';
import { findSameHeadPregateReceipt, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48623-PROOF',
  title: 'The landing tick requires a green receipt for the repaired run-doctor head',
  async run(ctx) {
    const review = loadActDoors('REVIEW-LOOP', undefined, 'tc', 5);
    if (review.find(d => d.id === 'review-direction')?.perHourMax !== 10)
      return { ok: false, diff: 'Scoped review demand cap lost during merge' };
    const retry = loadActDoors('run-doctor').find(d => d.id === 'run-retry-other-host');
    if (retry?.perHourMax !== 1 || retry.ceiling !== 40)
      return { ok: false, diff: 'Run-doctor retry floor or ceiling lost during merge' };
    const head = 'b'.repeat(40);
    // The receipt directory prefix alone cannot prove the full head.
    const oldHead = head.slice(0, 12) + 'a'.repeat(28);
    const pr: PrInfo = { number: 48623, head, title: 'Run doctor repairs', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/kit/elan-organ/run-repair.ts', 'src/kit/elan-organ/act-doors.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: DEFAULT_HOSTS[0]!.host,
      focused: ['src/loop-agent/bodies/run-doctor.test.ts'] };
    const cases = [
      { name: 'missing', stored: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'stale', stored: { ...receipt, head: oldHead }, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: receipt, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', stored: receipt, fail: 0, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const stateRoot = join(ctx.universeRoot, fixture.name);
      const stored = fixture.stored;
      const lane = stored?.red ? 'PREGATE-RED' : 'PREGATE-GREEN';
      if (stored) {
        const dir = join(pregateLaneDir(lane, stateRoot), `${pr.number}-${stored.head.slice(0, 12)}-fixture`);
        writePregateReceipt(dir, { pr: pr.number, head: stored.head, host: stored.host, focused: stored.focused,
          steps: stored.red?.failed ?? [{ name: 'focused', exit: 0 }], failure: stored.red?.failure });
      }
      const deps: LandDeps = {
        now: () => new Date('2026-12-19T00:00:00Z'),
        stateRoot,
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => findSameHeadPregateReceipt(stateRoot, number, wanted, { lane }),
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
