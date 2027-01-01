import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 58640;
const REPAIRED_HEAD = 'e49c09ad9b0b8738496aa90c833f90d2e828c850';
const OLD_HEAD = '92dd62bc555e040fcad916d622e231b821de5443';
const PR_FILES = [
  'apps/desktop/src/booth-studio/renderer.ts',
  'src/ux-sim/sim-world/desktop/pavilion-commands-in-elanous.ts',
  'src/ux-sim/sim-world/supervisors/fu-edge-rtcu-kill-switch-hotkey.ts',
];

// The live pregate is measured by HQ. This scene proves the real landing admission path
// against the repaired head, including conflict, red, stale, missing and repeated receipts.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58640-PROOF',
  title: 'PR #58640 admits one green same-head receipt after conflict and red refusals',
  async run(ctx) {
    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair the sealed pregate for the booth renderer', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58640-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null, olderHead: string | null = null, reviewed = true) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2027-01-01T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => {
          reads.push([number, wanted]);
          return number === PR && receipt?.head === wanted ? receipt : null;
        },
        olderReceiptHead: () => olderHead,
        focused: row => row.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        terra: () => reviewed ? { verdict: 'pass', securityFindings: [] } : null,
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        reads,
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', null, OLD_HEAD);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'pregate', exit: 1 }] } });
    const unreviewed = await tick('unreviewed', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { missing, stale, conflict, red, unreviewed, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.58640.proof', observed);

    const checks = {
      missing: !missing.error && missing.decision?.cls === 'no-receipt',
      stale: !stale.error && stale.decision?.cls === 'stale-head',
      conflict: !conflict.error && conflict.decision?.cls === 'merge-conflict',
      red: !red.error && red.decision?.cls === 'pregate-red',
      unreviewed: !unreviewed.error && unreviewed.decision?.cls === 'contract-scene-absent',
      sameHeadRead: accepted.reads.some(([number, head]) => number === PR && head === REPAIRED_HEAD),
      green: !accepted.error && accepted.decision?.action === 'land' && accepted.landed?.head === REPAIRED_HEAD,
      repeated: !repeated.error && repeated.decision === undefined,
      landedOnce: attempts.join(',') === 'green',
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length
      ? simWorldFailure(JSON.stringify({ failed, observed, checks }), 'PR #58640 must admit exactly one repaired same-head green receipt')
      : { ok: true };
  },
}];
