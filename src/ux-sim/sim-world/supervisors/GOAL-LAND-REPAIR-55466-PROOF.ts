import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as routing } from './scene-tool-routed-before-run.js';
import type { SimWorldScenario } from '../types.js';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { liveSceneTools, loadJobKinds } from '../../../kit/gate-desk/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55466-PROOF',
  title: 'Scene routing repair and same-head landing admission',
  async run(ctx) {
    const routeResult = await routing[0]!.run(ctx);
    assert.equal(routeResult.ok, true, JSON.stringify(routeResult));
    const now = 1700000000000, build = 'c'.repeat(40);
    const store = fileDeskStore(join(ctx.universeRoot, 'fresh-head'), () => now);
    const kinds = loadJobKinds();
    submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'graph', scene: 'SCENE', pr: '101', head: build, version: '1', cell: 'C1' } }, now);
    let present = false, fetches = 0;
    const git = (args: readonly string[]) => {
      if (args[0] === 'fetch') { fetches++; present = true; return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'cat-file') return { status: present ? 0 : 1, stdout: '', stderr: '' };
      if (args[0] === 'grep') return { status: 0, stdout: `${build}:src/ux-sim/worlds/sim-world-graph.yaml\n`, stderr: '' };
      if (args[0] === 'show' && args[1]?.endsWith('sim-world-graph.yaml')) return { status: 0, stdout: 'world: graph\nscenarios:\n  - id: SCENE\n    tools: [typst]\n', stderr: '' };
      return { status: 1, stdout: '', stderr: '' };
    };
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [
      { host: 'without', free: 8, tags: ['capability:userns'], toolchain: { typst: false } },
      { host: 'ready', free: 2, tags: ['capability:userns'], toolchain: { typst: true } },
    ], launch: () => 1, alive: () => true, kill: () => {}, sceneTools: job => liveSceneTools(job, git) });
    assert.deepEqual(report.launched.map(job => job.host), ['ready']);
    assert.equal(fetches, 1);
    ctx.recorder.event('fresh-head-dispatch', { host: report.launched[0]?.host, fetches });

    // The land tick is real; the PR and gate-host receipts are isolated boundary fixtures.
    const head = 'b'.repeat(40), oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 55466, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Route scenes with build tool declarations', author: 'fixture', files: ['src/kit/gate-desk/index.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/kit/gate-desk/host-toolchain-parity.test.ts'], focusedExit: 0 };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'same-head-green', receipt: green, older: null, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 55466 && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 55466);
      assert.equal(result.error, undefined, row.name);
      assert.ok(reads.some(([number, wanted]) => number === 55466 && wanted === head), row.name);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.55466', { case: row.name, action: decision.action, cls: decision.cls ?? null });
    }
    return { ok: true };
  },
}];
