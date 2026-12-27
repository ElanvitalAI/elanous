import { resolve, join } from 'node:path';
import { exportImportCheck } from '../../../../scripts/ci-public-export-import-gate.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 58403;
const HEAD = 'b'.repeat(40); // Synthetic head; the live receipt must be measured separately.
const OLD_HEAD = 'a'.repeat(40);
const PROBE = 'apps/desktop/src/daemon-probe.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58403-PROOF',
  title: 'Public probe imports and same-head landing admission',
  async run(ctx) {
    const imports = await exportImportCheck([PROBE], resolve(import.meta.dir, '../../../..'));
    if (!imports.measured || imports.hits.length !== 0) {
      return simWorldFailure('public probe import check failed or was not measured', JSON.stringify(imports));
    }
    const pr: PrInfo = { number: PR, head: HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Desktop probe repair', author: 'fixture', files: [PROBE] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: HEAD, host: 'fixture',
      focused: ['apps/desktop/src/desktop-snapshot.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && wanted === HEAD ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [], land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      if (result.error) throw new Error(result.error);
      return { decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    }
    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    if (missing.decision?.cls !== 'no-receipt' || stale.decision?.cls !== 'no-receipt'
      || conflict.decision?.cls !== 'merge-conflict' || red.decision?.cls !== 'pregate-red' || attempts.length !== 0) {
      return simWorldFailure('refusal admission', JSON.stringify({ missing, stale, conflict, red, attempts }));
    }
    const accepted = await tick('green', green);
    const again = await tick('green', green);
    if (accepted.decision?.action !== 'land' || accepted.landed?.head !== HEAD
      || again.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('same-head admission', JSON.stringify({ accepted, again, attempts }));
    }
    ctx.recorder.event('land.repair.58403.proof', { conflict: conflict.decision.cls, red: red.decision.cls,
      landedHead: accepted.landed.head, attempts });
    return { ok: true };
  },
}];
