import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59314-PROOF',
  title: 'Preserved Node shim assertions and same-head landing decision',
  async run(ctx) {
    try {
      // The repair merge itself must contain both original heads, even if later commits follow it.
      checkParents();
      const launcher = ctx.readProduct('bin/elanous.cjs');
      assert.match(launcher, /ELANOUS_INSTALL_YES/);
      assert.match(launcher, /BUN_INSTALL/);
      const source = readFileSync('test/bin-node-shim.test.ts', 'utf8');
      for (const assertion of ["expect(pkg.bin).toEqual({", "elanous: './bin/elanous.cjs'", "eln: './bin/elanous.cjs'", "els: './bin/elanous.cjs'", "'hq-fence': './bin/hq-fence'", "expect(pkg.bin.elanous).toBe('./bin/elanous.cjs')", "expect(pkg.bin.eln).toBe('./bin/elanous.cjs')", 'isolatedShim()']) assert.ok(source.includes(assertion), assertion);
      const test = spawnSync('bun', ['test', 'test/bin-node-shim.test.ts'], { encoding: 'utf8', timeout: 120_000 });
      assert.equal(test.status, 0, test.stderr);
      assert.match(test.stderr, /6 pass/); // A skipped Node suite is not evidence.
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const pr: PrInfo = { number: 59314, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair PR 59314', author: 'OP', files: ['test/bin-node-shim.test.ts'] };
      for (const outcome of ['green', 'red', 'wrong-head', 'review-fail'] as const) {
        const root = join(ctx.universeRoot, outcome);
        const receipt: Receipt = { dir: root, rawDir: root, host: 'synthetic', head: outcome === 'wrong-head' ? 'b'.repeat(40) : head, focused: ['test/bin-node-shim.test.ts'], focusedExit: 0 };
        let calls = 0;
        const deps: LandDeps = { now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, wanted) => number === pr.number && wanted === receipt.head ? receipt : null,
          reviewHold: (candidate) => { assert.equal(candidate.head, head); return outcome === 'review-fail' ? { admit: false, cls: 'review-fail', why: 'synthetic failed review' } : { admit: true, via: 'clear', why: 'synthetic clear review' }; },
          olderReceiptHead: () => null, focused: () => ({ pass: 6, fail: outcome === 'red' ? 1 : 0 }), security: () => [],
          land: async (_pr, got) => { calls++; assert.equal(got.head, head); return { rc: 0, text: 'synthetic merge' }; }, post: () => {}, record: () => {} };
        const result = await tickLand(deps);
        assert.equal(result.error, undefined);
        assert.equal(result.decisions.find(d => d.pr === 59314)?.action === 'land', outcome === 'green');
        assert.equal(calls, outcome === 'green' ? 1 : 0);
        assert.equal(result.landed.includes(59314), outcome === 'green');
        ctx.recorder.event('land-repair.59314', { outcome, calls });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure('PR 59314 landing proof failed', String(error)); }
  },
}];

function checkParents(): void {
  for (const parent of ['86d7ae4976af', 'e603b1930fa4']) {
    execFileSync('git', ['merge-base', '--is-ancestor', parent, 'HEAD']);
  }
}
