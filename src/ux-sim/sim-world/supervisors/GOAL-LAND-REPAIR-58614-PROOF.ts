import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { applySandbox } from '../../../shell-primitive/sandbox.js';
import { capsuleShellCommandReject } from '../../../worker/capsule-shell-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58614-PROOF',
  title: 'Capsule merge preserves temp isolation and the landing tick requires a same-head green receipt',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-58614-'));
    try {
      const repo = join(root, 'repo');
      const scratch = join(root, 'scratch');
      const host = join(root, 'host-file');
      const hidden = join(root, 'credential');
      mkdirSync(repo);
      mkdirSync(scratch);
      writeFileSync(host, 'original');
      const refusal = capsuleShellCommandReject(`echo changed > ${host}`, repo, { scratchDir: scratch });
      const profile = applySandbox({ command: ['true'], cwd: repo, sandbox: 'strict', tempDir: scratch, restrictTemp: true, hidden: [hidden] }, { platform: 'darwin' }).command[2]!;
      const capsuleOk = !!refusal?.includes('workspace-requires-child-harness')
        && profile.includes(`(allow file-write* (subpath "${realpathSync(scratch)}"))`)
        && profile.includes(`(deny file-read* file-write* (subpath "${hidden}"))`)
        && !profile.includes('(allow file-write* (subpath "/private/tmp"))');
      if (!capsuleOk) return simWorldFailure(JSON.stringify({ refusal, profile }), 'Merged capsule confinement must retain scratch isolation and hidden paths');

      const oldHead = 'a'.repeat(40);
      const repairedHead = 'b'.repeat(40);
      const pr: PrInfo = { number: 58614, head: repairedHead, title: 'Repair capsule temp isolation', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/shell-primitive/sandbox.ts'] };
      const green: Receipt = { head: repairedHead, dir: root, rawDir: root, host: 'fixture', focused: ['src/worker/capsule-shell-guard.test.ts'], focusedExit: 0 };
      const runTick = async (name: string, receipt: Receipt | null, olderHead: string | null = null, reviewed = true) => {
        const stateRoot = join(root, name);
        mkdirSync(stateRoot);
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          stateRoot, now: () => new Date('2026-12-31T00:00:00Z'), mode: 'live', dry: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, head) => { reads.push([number, head]); return receipt && receipt.head === head ? receipt : null; },
          olderReceiptHead: () => olderHead,
          focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
          security: () => [], terra: () => reviewed ? { verdict: 'pass', securityFindings: [] } : null, land: async () => { throw new Error('dry tick attempted a real landing'); }, post: () => {}, record: () => {},
        };
        const result = await tickLand(deps);
        return { error: result.error, decision: result.decisions.find(d => d.pr === 58614 && d.head === repairedHead), reads };
      };
      const conflict = await runTick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
      const red = await runTick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
      const stale = await runTick('stale', null, oldHead);
      const missing = await runTick('missing', null);
      const unreviewed = await runTick('unreviewed', green, null, false);
      const repaired = await runTick('green', green);
      const checks = {
        conflict: !conflict.error && conflict.decision?.action === 'refuse' && conflict.decision.cls === 'merge-conflict',
        red: !red.error && red.decision?.action === 'refuse' && red.decision.cls === 'pregate-red',
        stale: !stale.error && stale.decision?.action === 'refuse' && stale.decision.cls === 'stale-head',
        missing: !missing.error && missing.decision?.action === 'wait' && missing.decision.cls === 'no-receipt',
        unreviewed: !unreviewed.error && unreviewed.decision?.action === 'wait' && unreviewed.decision.cls === 'review-required',
        sameHeadRead: repaired.reads.some(([number, head]) => number === 58614 && head === repairedHead),
        green: !repaired.error && repaired.decision?.action === 'land',
      };
      ctx.recorder.event('land.repair.58614', checks);
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure(JSON.stringify({ failed, conflict, red, stale, missing, unreviewed, repaired }), 'Landing must refuse conflicts, red and stale receipts and admit the same-head green receipt') : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
