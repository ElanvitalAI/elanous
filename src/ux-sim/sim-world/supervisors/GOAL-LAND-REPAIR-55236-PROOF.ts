import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as gridLandsProof } from '../fleet/grid-lands-what-it-made.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = 'f555a8a80ef73e88287453c8e444c462a77a0355';
const pr: PrInfo = {
  number: 55236,
  head,
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: 'Repair PR 55236',
  author: 'joosung80',
  files: [
    'src/kit/grid/carry.ts',
    'src/kit/grid/carry-live.ts',
    'src/kit/grid/carry-end.test.ts',
    'src/ux-sim/sim-world/fleet/grid-lands-what-it-made.ts',
    'src/ux-sim/worlds/expect/fleet/grid-lands-what-it-made.json',
  ],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55236-PROOF',
  title: 'PR #55236 grid proof and same-head landing receipt',
  async run(ctx) {
    try {
      const gridResult = await gridLandsProof[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'grid-lands') });
      assert.equal(gridResult.ok, true, gridResult.ok ? undefined : `${gridResult.reason}: ${gridResult.diff ?? ''}`);

      for (const name of ['conflict', 'red', 'wrong-head', 'green'] as const) {
        const root = join(ctx.universeRoot, name);
        const receipt: Receipt = {
          dir: root,
          rawDir: root,
          host: 'synthetic',
          head: name === 'wrong-head' ? 'b'.repeat(40) : head,
          focused: ['src/kit/grid/carry-end.test.ts'],
          focusedExit: 0,
          ...(name === 'conflict' ? { red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } } : {}),
        };
        let calls = 0;
        const deps: LandDeps = {
          now: () => new Date('2026-12-28T00:00:00Z'),
          stateRoot: root,
          mode: 'live',
          synthetic: true,
          slots: 1,
          listPrs: async () => [pr],
          prNow: async () => pr,
          receipt: (number, wanted) => (number === pr.number && wanted === receipt.head ? receipt : null),
          olderReceiptHead: () => null,
          focused: () => ({ pass: 16, fail: name === 'red' ? 1 : 0 }),
          security: () => [],
          land: async (_pr, got) => {
            calls++;
            assert.equal(got.head, head);
            return { rc: 0, text: 'synthetic merge' };
          },
          post: () => {},
          record: () => {},
        };
        const result = await tickLand(deps);
        const decision = result.decisions.find(d => d.pr === pr.number);
        assert.equal(result.error, undefined);
        assert.equal(decision?.action === 'land', name === 'green');
        assert.equal(calls, name === 'green' ? 1 : 0);
        if (name === 'conflict') assert.equal(decision?.cls, 'merge-conflict');
        if (name === 'red') assert.equal(decision?.cls, 'baseline-failing-focused');
        assert.equal(result.landed.includes(pr.number), name === 'green');
        ctx.recorder.event('land-repair.55236', { name, action: decision?.action, calls });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure('PR 55236 landing proof failed', String(error));
    }
  },
}];
