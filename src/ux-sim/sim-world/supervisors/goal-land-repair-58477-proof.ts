import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58477-PROOF',
  title: 'The spawn ratchet passes and the landing tick requires a same-head green receipt',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const gate = Bun.spawnSync(['bun', 'test', 'test/rules-contract.test.ts', '-t', '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다'],
      { cwd: root, stdout: 'pipe', stderr: 'pipe', timeout: 120_000 });
    const output = gate.stdout.toString() + gate.stderr.toString();
    if (gate.exitCode !== 0 || !output.includes('1 pass') || !output.includes('0 fail'))
      return simWorldFailure('Spawn ratchet did not pass', output);

    const work = mkdtempSync(join(ctx.universeRoot, 'land-repair-58477-'));
    try {
      // These receipts are fixtures; a live pregate result is separate evidence.
      const head = '6aec6f6f5e982df2325fdfb1e95b5c7254b7e2ab';
      const old = '162a495c906d0eca83cba8985d4e894dcd0632f9';
      const file = 'src/ux-sim/sim-world/ops/real-road-update-all-retired-op-seat-baton.ts';
      const pr: PrInfo = { number: 58477, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair rules and ratchets', author: 'fixture', files: [file] };
      const green: Receipt = { head, dir: work, rawDir: work, host: 'fixture', focused: [file], focusedExit: 0 };
      const attempts: string[] = [];
      async function tick(name: string, receipt: Receipt | null, older: string | null = null) {
        const stateRoot = join(work, name);
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          stateRoot, now: () => new Date('2026-12-31T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, wanted) => { reads.push([number, wanted]); return number === 58477 && receipt?.head === wanted ? receipt : null; },
          olderReceiptHead: () => older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
        };
        const result = await tickLand(deps);
        return { error: result.error ?? null, decision: result.decisions.find(d => d.pr === 58477), reads,
          landed: readLedger(stateRoot).filter(row => row.pr === 58477 && row.event === 'landed') };
      }
      const missing = await tick('missing', null);
      const stale = await tick('stale', null, old);
      const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
      const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
      const accepted = await tick('green', green);
      const again = await tick('green', green);
      const observed = { missing, stale, conflict, red, accepted, again, attempts };
      ctx.recorder.event('land.repair.58477', observed);
      if ([missing, stale, conflict, red, accepted, again].some(row => row.error !== null)
        || missing.decision?.cls !== 'no-receipt' || stale.decision?.cls !== 'stale-head'
        || conflict.decision?.action !== 'refuse' || conflict.decision.cls !== 'merge-conflict'
        || red.decision?.action !== 'refuse' || red.decision.cls !== 'pregate-red'
        || !accepted.reads.some(([number, wanted]) => number === 58477 && wanted === head)
        || accepted.decision?.action !== 'land' || accepted.landed.length !== 1 || accepted.landed[0]?.head !== head
        || again.decision !== undefined || again.landed.length !== 1 || attempts.join(',') !== 'green')
        return simWorldFailure('Unexpected landing decision', JSON.stringify(observed));
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
