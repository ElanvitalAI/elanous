// Synthetic receipts exercise the land tick; they do not establish a live pregate result.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as clampScenarios } from './vm-lease-extend-door-rest-clamp-reason.js';
import { simWorldScenarios as contentionScenarios } from '../ops/vm-lease-extend-same-lock.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56347-PROOF',
  title: 'Merged lease scenes survive main and landing requires a same-head green receipt',
  async run(ctx) {
    for (const id of ['VM-LEASE-EXTEND-DOOR-REST-CLAMP-REASON', 'VM-LEASE-EXTEND-DOOR-REST-CLAMP-REASON-MAIN', 'VM-LEASE-EXTEND-SAME-LOCK']) {
      const scene = [...clampScenarios, ...contentionScenarios].find(s => s.id === id);
      if (!scene) return simWorldFailure(id, 'Required merged lease scene is missing');
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }

    const head = 'a'.repeat(40);
    const oldHead = 'e876f84916278bffb9b15a5f0c829a3cdc750316';
    const pr: PrInfo = { number: 56347, head, title: 'Lease clamp repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/res-graphs/vm-lease.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/res-graphs/vm-lease-clamp-rollback.test.ts'] };
    const cases: { name: string; receipt: Receipt | null; olderHead: string | null; action: string; cls: string | undefined }[] = [
      { name: 'missing', receipt: null, olderHead: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, olderHead: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'green', receipt: green, olderHead: null, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T03:48:00Z'), stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.olderHead, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      if (tick.error || decision?.action !== row.action || decision?.cls !== row.cls || (row.name === 'green' && decision.head !== head)) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: tick.error }), 'Unexpected landing decision');
      }
      ctx.recorder.event('land.repair.56347.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
