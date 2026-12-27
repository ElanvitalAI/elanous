import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as personWaitScenarios } from '../fleet/person-wait-frees-seat.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56421-PROOF',
  title: 'PR #56421 person-wait-frees-seat scenario passes and landing requires a same-head green receipt',
  async run(ctx) {
    const personWait = personWaitScenarios.find(s => s.id === 'PERSON-WAIT-FREES-SEAT');
    if (!personWait) {
      return { ok: false, reason: 'PERSON-WAIT-FREES-SEAT scenario not found in person-wait-frees-seat.ts', diff: '' };
    }
    const scenarioUniverse = join(ctx.universeRoot, 'person-wait-frees-seat');
    mkdirSync(scenarioUniverse, { recursive: true });
    const simResult = await personWait.run({ ...ctx, universeRoot: scenarioUniverse });
    if (!simResult.ok) return simResult;

    const head = '8c4b7bfb0ae36134f6e189f72af5729487e10461';
    const oldHead = '93ea884d5ff455fdee527c8e1aaa440b2b1ab8b5';
    const pr: PrInfo = {
      number: 56421,
      head,
      title: 'fleet: PERSON-WAIT-FREES-SEAT — implement board cell PERSON-WAIT-FREES-SEAT (0.4.27 · P0)',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'src/kit/fleet-conductor/graph-nodes.ts',
        'src/kit/fleet-conductor/person-wait.ts',
        'src/kit/handover/person-wait.ts',
        'src/ux-sim/sim-world/fleet/person-wait-frees-seat.ts',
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
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T03:15:00Z'),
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
