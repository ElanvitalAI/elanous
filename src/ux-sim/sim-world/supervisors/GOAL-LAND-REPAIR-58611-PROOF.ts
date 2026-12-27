// Synthetic receipts exercise admission; they are not a live pregate result.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58611-PROOF',
  title: 'Capacity replay survives the merge and landing requires a same-head green receipt',
  async run(ctx) {
    const replay = spawnSync('bun', ['test', 'src/res-graphs/capacity-rubric.sim.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
    });
    if (replay.status !== 0) return simWorldFailure(String(replay.stderr), 'Capacity replay failed or could not run');

    const head = 'a'.repeat(40);
    const oldHead = '69f7cda2c770c7d0e378b13e6335eca2952bbae8';
    const pr: PrInfo = { number: 58611, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair capacity replay', author: 'fixture', files: ['src/res-graphs/capacity-rubric.sim.test.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/res-graphs/capacity-rubric.sim.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    const cases: Array<{ name: string; receipt: Receipt | null; fail: number; cls: string | undefined; landed: boolean }> = [
      { name: 'missing', receipt: null, fail: 0, cls: 'no-receipt', landed: false },
      { name: 'stale', receipt: { ...green, head: oldHead }, fail: 0, cls: 'no-receipt', landed: false },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, fail: 0, cls: 'merge-conflict', landed: false },
      { name: 'red', receipt: green, fail: 1, cls: 'baseline-failing-focused', landed: false },
      { name: 'green', receipt: green, fail: 0, cls: undefined, landed: true },
    ];
    for (const row of cases) {
      const stateRoot = join(ctx.universeRoot, row.name);
      mkdirSync(stateRoot, { recursive: true });
      const result = await tickLand({
        stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => row.receipt,
        olderReceiptHead: () => null, focused: () => ({ pass: row.fail ? 0 : 1, fail: row.fail }),
        security: () => [], land: async () => { attempts.push(row.name); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      });
      const decision = result.decisions.find(d => d.pr === 58611);
      const landed = readLedger(stateRoot).some(entry => entry.pr === 58611 && entry.event === 'landed');
      if (result.error || decision?.cls !== row.cls || landed !== row.landed) {
        return simWorldFailure(JSON.stringify({ name: row.name, decision, landed, error: result.error }), 'Unexpected landing decision');
      }
    }
    if (attempts.join(',') !== 'green') return simWorldFailure(JSON.stringify(attempts), 'Only same-head green may land');
    ctx.recorder.event('land.repair.58611.proof', { replay: 'pass', attempts });
    return { ok: true };
  },
}];
