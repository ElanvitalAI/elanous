// GOAL-LAND-REPAIR-59158-PROOF — PR #59158 changed-tsc repair and same-head landing admission proof.
// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';
import { majoritySpotInstall, majoritySpots, simWorldScenarios as fleetScenarios } from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59158-PROOF',
  title: 'PR #59158 repaired supervisor scenarios pass and landing requires a same-head green receipt',
  async run(ctx) {
    const fleetScene = fleetScenarios.find(s => s.id === 'GOAL-FLEET-CANARY-AFTER-RAIL-PROOF');
    if (!fleetScene) return { ok: false, reason: 'Fleet canary scene missing', diff: '' };
    // Synthetic heads exercise same-head admission without depending on the checkout.
    const head = '1111111111111111111111111111111111111111';
    // Exercise both merged majority-spot paths directly. The full fleet scene remains
    // available under its own SimKit pack; re-running all of it here exceeds this proof's budget.
    const older = await majoritySpotInstall(join(ctx.universeRoot, 'merged-majority-install'));
    const newer = await majoritySpots(join(ctx.universeRoot, 'merged-majority-spots'));
    const spots = ['spot-1', 'spot-2', 'spot-3', 'spot-4'];
    const checks: [string, unknown, unknown][] = [
      ['install return codes', [0, 1], [older.rc, older.failureRc]],
      ['install isolated spots', spots, older.isolated.filter(x => x.disposable).map(x => x.host).sort()],
      ['install excludes spots', [], older.installed.filter(host => older.spots.includes(host))],
      ['install names failures', spots, older.spots.filter(host => older.errors.some(line => line.includes(host)))],
      ['install canary', 'ok', older.canary?.reason],
      ['install canary host', true, !!older.canary?.host && older.installed.includes(older.canary.host) && !older.spots.includes(older.canary.host)],
      ['install queued and pinned', [true, true, true], [older.queued, older.firstPin === older.sha, older.lastPin === older.sha]],
      ['spot return codes', [0, 0, 1], [newer.initial, newer.rc, newer.failed]],
      ['spot names', spots, newer.names],
      ['spot excluded', spots, newer.excluded],
      ['spot replacement reasons', [
        'its copy of the source does not have this commit: replace the server',
        'its copy of the source does not have this commit: replace the server',
        'its copy of the source does not have this commit: replace the server',
        'its copy of the source does not have this commit: replace the server',
      ], newer.replacementReasons],
      ['spot readiness', spots.map(host => [host, newer.sha]), newer.leftBehind],
      ['spot canary and pin', [true, true, true], [newer.received, newer.installedPin === newer.sha, newer.afterFailure === newer.sha]],
    ];
    for (const [name, expected, observed] of checks) {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) {
        if (name === 'spot canary and pin' && !newer.received) {
          const db = canaryLedger(join(ctx.universeRoot, 'merged-majority-spots'));
          try {
            const rows = db.query('SELECT goal, row FROM results WHERE installSha=?').all(newer.sha);
            return { ok: false, reason: `Merged fleet check failed: ${name}`, diff: JSON.stringify({ expected, observed, canaryResults: rows }) };
          } finally { db.close(); }
        }
        return { ok: false, reason: `Merged fleet check failed: ${name}`, diff: JSON.stringify({ expected, observed }) };
      }
    }
    ctx.recorder.event('land.repair.59158.merged-fleet', { checks: checks.length });
    const oldHead = '7f95794a97d2bf1c359d4db53e079784078a3b17';
    const pr: PrInfo = {
      number: 59158,
      head,
      title: 'Preserve both fleet canary scenes',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'src/ux-sim/sim-world/supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.ts',
      ],
    };
    const baseReceipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59158-PROOF.sim.test.ts'],
    };

    const cases: ReadonlyArray<{
      name: string;
      receipt: Receipt | null;
      olderHead: string | null;
      fail: number;
      action: string;
      cls: string | undefined;
    }> = [
      { name: 'green', receipt: baseReceipt, olderHead: null, fail: 0, action: 'land', cls: undefined },
      { name: 'missing', receipt: null, olderHead: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T03:48:00Z'),
        stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === pr.number && row.receipt && row.receipt.head === wanted ? row.receipt : null),
        olderReceiptHead: () => row.olderHead,
        focused: () => ({ pass: 1, fail: row.fail }),
        terra: (number, wanted) => number === 59158 && wanted === head ? { verdict: 'pass', securityFindings: [] } : null,
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {},
        record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== row.action || decision?.cls !== row.cls) {
        return {
          ok: false,
          reason: 'Unexpected landing decision',
          diff: JSON.stringify({ case: row.name, decision, error: result.error }),
        };
      }
      ctx.recorder.event('land.repair.59158.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
