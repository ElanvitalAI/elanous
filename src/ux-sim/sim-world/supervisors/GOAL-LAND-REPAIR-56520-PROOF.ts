// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as loopStatusScenarios } from './loop-status-check-refuses-its-own-home.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56520-PROOF',
  title: 'PR #56520 loop-status-check-refuses-its-own-home scenario passes and landing requires a same-head green receipt',
  async run(ctx) {
    const loopStatus = loopStatusScenarios.find(s => s.id === 'LOOP-STATUS-CHECK-REFUSES-ITS-OWN-HOME');
    if (!loopStatus) {
      return { ok: false, reason: 'LOOP-STATUS-CHECK-REFUSES-ITS-OWN-HOME scenario not found', diff: '' };
    }
    const scenarioUniverse = join(ctx.universeRoot, 'loop-status-check-refuses-its-own-home');
    mkdirSync(scenarioUniverse, { recursive: true });
    const simResult = await loopStatus.run({ ...ctx, universeRoot: scenarioUniverse });
    if (!simResult.ok) return simResult;

    const head = 'dc425f75b860d687c7bfb6819c5fd13b027a0198';
    const oldHead = '7649efc333385dc2c4e312dc063c91bda37f78d1';
    const pr: PrInfo = {
      number: 56520,
      head,
      title: 'fix(loops): accept legitimate HQ home alias in scheduled loop status check (LOOP-STATUS-CHECK-REFUSES-ITS-OWN-HOME)',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'src/domains/schedule-registry.ts',
        'src/loops/host-schedule-run.ts',
        'src/ux-sim/sim-world/supervisors/loop-status-check-refuses-its-own-home.ts',
      ],
    };
    const baseReceipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['test/rules-contract.test.ts'],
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
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T05:00:00Z'),
        stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === pr.number && row.receipt && row.receipt.head === wanted ? row.receipt : null),
        olderReceiptHead: () => row.olderHead,
        focused: () => ({ pass: 1, fail: row.fail }),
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
      ctx.recorder.event('land.repair.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
