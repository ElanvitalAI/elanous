import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as voiceProof } from './goal-main-types-95e86df7fe7b-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = 'a'.repeat(40); // Synthetic only: not an actual pregate receipt.
const pr: PrInfo = { number: 59429, head, base: 'main', draft: false, state: 'OPEN',
  title: 'Repair PR 59429', author: 'OP', files: ['src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts'] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59429-PROOF',
  title: 'Voice proof and synthetic same-head landing receipt',
  async run(ctx) {
    try {
      assert.deepEqual(await voiceProof[0]!.run(ctx), { ok: true });
      for (const name of ['conflict', 'red', 'wrong-head', 'green'] as const) {
        const root = join(ctx.universeRoot, name);
        const receipt: Receipt = { dir: root, rawDir: root, host: 'synthetic', head: name === 'wrong-head' ? 'b'.repeat(40) : head,
          focused: ['src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.sim.test.ts'], focusedExit: 0,
          ...(name === 'conflict' ? { red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } } : {}) };
        let calls = 0;
        const deps: LandDeps = { now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, wanted) => number === pr.number && wanted === receipt.head ? receipt : null,
          olderReceiptHead: () => null, focused: () => ({ pass: 2, fail: name === 'red' ? 1 : 0 }), security: () => [],
          land: async (_pr, got) => { calls++; assert.equal(got.head, head); return { rc: 0, text: 'synthetic merge' }; },
          post: () => {}, record: () => {} };
        const result = await tickLand(deps);
        const decision = result.decisions.find(d => d.pr === pr.number);
        assert.equal(result.error, undefined);
        assert.equal(decision?.action === 'land', name === 'green');
        assert.equal(calls, name === 'green' ? 1 : 0);
        if (name === 'conflict') assert.equal(decision?.cls, 'merge-conflict');
        if (name === 'red') assert.equal(decision?.cls, 'baseline-failing-focused');
        assert.equal(result.landed.includes(pr.number), name === 'green');
        ctx.recorder.event('land-repair.59429', { name, action: decision?.action, calls });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure('PR 59429 synthetic landing proof failed', String(error)); }
  },
}];
