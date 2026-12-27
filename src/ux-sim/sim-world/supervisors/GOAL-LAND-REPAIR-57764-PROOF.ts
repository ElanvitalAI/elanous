// This scene tests the repaired tree and synthetic landing decisions; it is not a live pregate receipt.
import { join, resolve } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57764-PROOF',
  title: 'Studio route ratchets pass and landing requires a green current-head receipt',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const tests = ['scripts/ratchets/web-page-imports.test.ts', 'apps/pwa/src/components/shell/sidebar-nav-items.test.ts', 'apps/pwa/src/lib/studio-public-catalog.test.ts'];
    const child = Bun.spawn([process.execPath, 'test', ...tests], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) return simWorldFailure(`${stdout}\n${stderr}`, 'studio-ratchets');

    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const oldHead = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const pr: PrInfo = { number: 57764, head, title: 'studio route repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: tests };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: tests };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; old: string | null; pass: number; fail: number; action: string; cls?: string }> = [
      { name: 'same-head-green', receipt: green, old: null, pass: 1, fail: 0, action: 'land' },
      { name: 'missing', receipt: null, old: null, pass: 1, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, old: oldHead, pass: 1, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, old: null, pass: 1, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'ratchets-red', receipt: { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, old: null, pass: 1, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'new-main-red', receipt: green, old: null, pass: 0, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'empty', receipt: green, old: null, pass: 0, fail: 0, action: 'refuse', cls: 'baseline-failing-focused' },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 57764 && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.old, focused: () => ({ pass: row.pass, fail: row.fail }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      if (tick.error || tick.decisions.length !== 1 || decision?.head !== head || decision.action !== row.action || decision.cls !== row.cls) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: tick.error }), 'landing-decision');
      }
      ctx.recorder.event('land.repair.57764', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
