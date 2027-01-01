import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as doctorScenarios } from '../desktop/doctor-claude-desktop-optional.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52720-PROOF',
  title: 'Doctor behavior and landing admission after PR 52720 is repaired',
  async run(ctx) {
    // Exercise the merged doctor command, including plain, --json and --fix on both platforms.
    const doctor = doctorScenarios.find((scenario) => scenario.id === 'DOCTOR-CLAUDE-DESKTOP-OPTIONAL');
    assert.ok(doctor, 'doctor scene is registered');
    const result = await doctor.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'doctor') });
    assert.equal(result.ok, true, JSON.stringify(result));

    // Receipts are simulated; the real train must still produce one for the actual head.
    const head = 'a'.repeat(40);
    const oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 52720, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Doctor optional desktop readiness', author: 'fixture', files: ['src/cli/doctor-cli.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot,
      host: 'fixture', focused: ['src/cli/doctor-readiness.test.ts'] };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'type-error', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-29T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      assert.equal(tick.error, undefined, row.name);
      assert.equal(tick.decisions.length, 1, row.name);
      assert.equal(tick.decisions[0]?.action, row.action, row.name);
      assert.equal(tick.decisions[0]?.cls, row.cls, row.name);
      assert.equal(tick.decisions[0]?.head, head, row.name);
      ctx.recorder.event('land.repair.52720', { case: row.name, action: row.action, cls: row.cls });
    }
    return { ok: true };
  },
}];
