import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 55076;
const OLD_HEAD = '03c34b148fa6b3f166e1b25c8fab548f243f693c';
const REPAIRED_HEAD = '1fb3cd59b8c72f24247ae81490ada35c8334fe18';
const FILES = ['apps/desktop/src/atelier-storyboard/storyboard-run.ts'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55076-PROOF',
  title: 'PR #55076 refuses stale, conflicting, red, and scene-less receipts before landing its repaired head',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'land-repair-55076-'));
    try {
      const pr = (head: string): PrInfo => ({
        number: PR, head, title: 'Repair PR #55076 changed-tsc', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: FILES,
      });
      const receipt = (head: string, extra: Partial<Receipt> = {}): Receipt => ({
        pr: PR, head, dir: root, rawDir: root, host: 'fixture', focused: FILES, focusedExit: 0, contractScenes: 'green', ...extra,
      });
      const tick = async (name: string, item: PrInfo, current: Receipt | null, older: string | null = null) => {
        const stateRoot = join(root, name); mkdirSync(stateRoot, { recursive: true });
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          now: () => new Date('2026-12-31T00:00:00Z'), stateRoot, mode: 'shadow', slots: 1,
          listPrs: async () => [item], prNow: async () => item,
          receipt: (number, head) => { reads.push([number, head]); return current && number === PR && head === current.head ? current : null; },
          olderReceiptHead: () => older,
          focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          land: async () => { throw Error('shadow tick attempted a live land'); }, post: () => {}, record: () => {},
        };
        const result = await tickLand(deps);
        return { result, decision: result.decisions.find(d => d.pr === PR && d.head === item.head), reads };
      };

      const sealedRed = await tick('sealed-red', pr(OLD_HEAD), receipt(OLD_HEAD, { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }));
      const conflict = await tick('merge-conflict', pr(REPAIRED_HEAD), receipt(REPAIRED_HEAD, { red: { failed: [{ name: 'merge-main', exit: 1 }] } }));
      const redOnMain = await tick('red-on-main', pr(REPAIRED_HEAD), receipt(REPAIRED_HEAD, { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }));
      const missingScene = await tick('missing-scene', pr(REPAIRED_HEAD), receipt(REPAIRED_HEAD, { contractScenes: 'absent' }));
      const stale = await tick('stale', pr(REPAIRED_HEAD), null, OLD_HEAD);
      const repaired = await tick('repaired-green', pr(REPAIRED_HEAD), receipt(REPAIRED_HEAD));
      const checks = {
        sealedRed: sealedRed.decision?.action === 'refuse' && sealedRed.decision.cls === 'pregate-red',
        conflict: conflict.decision?.action === 'refuse' && conflict.decision.cls === 'merge-conflict',
        redOnMain: redOnMain.decision?.action === 'refuse' && redOnMain.decision.cls === 'pregate-red',
        missingScene: missingScene.decision?.action === 'refuse' && missingScene.decision.cls === 'contract-scene-absent',
        stale: stale.decision?.action === 'refuse' && stale.decision.cls === 'stale-head',
        sameHeadRead: repaired.reads.some(([number, head]) => number === PR && head === REPAIRED_HEAD),
        repairedGreen: !repaired.result.error && repaired.decision?.action === 'land' && repaired.decision.cls === undefined,
      };
      ctx.recorder.event('land.repair.55076', checks);
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure(`failed checks: ${failed.join(', ')}`, 'GOAL-LAND-REPAIR-55076 proof failed') : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
