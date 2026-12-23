import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, nodeWrite, nodeVerify, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadOrphanPolicy } from '../../../kit/orphan-pr/index.js';
import { runOrphanAdopt } from '../../../kit/orphan-pr/live.js';
import { loadOwnerBodyPolicy } from '../../../kit/owner-body/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORPHAN-ADOPT-ARCHIVE-ATOMIC',
  title: 'Recover orphan push authority after interrupted adoption',
  async run(ctx) {
    const id = 'LAND-REPAIR-101';
    const now = new Date('2026-12-18T14:55:00Z');
    const results = [];
    for (const moved of [false, true]) {
      const root = join(ctx.universeRoot, moved ? 'moved' : 'retry');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const p = loadOrphanPolicy(undefined, root);
      const policy = loadFleetConductorPolicy();
      let head = 'a'.repeat(40);
      let isCrossRepository: boolean | undefined;
      const launched: string[] = [];
      const ports: ConductorPorts = {
        boards: () => ['0.4.21'], throughput: () => ({ lands: 0, target: 30 }),
        boardList: () => [{ id, title: 'Repair #101', status: 'yellow', priority: 'P1', doneCriterion: 'Repair passes', contract: simCellContract(id) }],
        boardSet: () => true, brain: async () => null, hosts: () => ['hand-a'],
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: (_host, _batch, goals) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
        readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
        prView: () => ({ state: 'OPEN', isDraft: false, isCrossRepository, head, branch: 'OP/repair', labels: [], title: '[OP] repair' }),
        hqLaneText: () => '101|green head=aaaaaaaaaaaa receipt=101-green', prReady: () => false, mail: () => false,
      };
      const d = { dir, now, ports, policy, runId: 'sim' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, status: moved ? 'carded' : 'done', why: 'old repair' } } }));
      const adopt = () => runOrphanAdopt(root, {
        openPrs: () => [{ number: 101, headRefOid: head, headRefName: 'OP/repair', createdAt: '2026-12-18T08:00:00Z' }],
        failOf: () => ({ at: '2026-12-18T11:00:00Z', verdict: 'fail' }), writerOf: () => null,
        conductorGoals: () => readLedger(d).goals, authorActs: () => ({ acting: false, why: 'ended' }),
        bodyPolicy: loadOwnerBodyPolicy(), body: { act: () => 'act', ticking: () => true, up: () => null, deputy: () => null },
      }, p, now);
      // Interrupt DSP after the supply append, before its adopted-map rename.
      const mark = join(root, p.adopted);
      mkdirSync(mark, { recursive: true });
      let interrupted = false;
      try { adopt(); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e; interrupted = true; }
      await nodeRead(d);
      const before = readLedger(d);
      rmdirSync(mark);
      adopt();
      // Supply alone cannot establish that this is a same-repository PR.
      await nodeRead(d);
      const unknown = readLedger(d);
      if (unknown.orphanArchives || unknown.goals[id]?.why !== 'old repair') {
        return { ok: false, diff: 'Archived a repair without confirming repository ownership' };
      }
      isCrossRepository = false;
      // Fail the conductor commit itself. A disk reader must still see the old goal and no grant.
      const temp = join(dir, `ledger.json.${process.pid}.tmp`);
      mkdirSync(temp);
      let failed = false;
      try { await nodeRead(d); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e; failed = true; }
      rmdirSync(temp);
      const disk = readLedger(d);
      const intact = failed && disk.goals[id]?.why === 'old repair' && !disk.orphanArchives;
      await nodeRead(d);
      const committed = readLedger(d);
      // Re-enter from disk before routing, then again after re-supply. Never remove the replacement.
      const retry = await nodeRead(d);
      nodeRoute(d);
      await nodeRead(d);
      await nodeWrite(d);
      nodeVerify(d);
      if (moved) head = 'aaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      nodePlace(d);
      const after = readLedger(d);
      results.push({ interrupted, intact, held: before.goals[id]?.why, early: !!before.orphanArchives,
        removed: !committed.goals[id], candidates: retry.candidates,
        supply: readFileSync(join(root, p.ledger), 'utf8').trim().split('\n').length,
        archived: after.orphanArchives?.[id]?.map(a => [a.goal?.status, a.goal?.why]),
        launched, status: after.goals[id]?.status });
    }
    ctx.recorder.event('orphan-recovery', { results });
    const want = [
      { interrupted: true, intact: true, held: 'old repair', early: false, removed: true, candidates: ['LAND-REPAIR-101@0.4.21'], supply: 1,
        archived: [['done', 'old repair']], launched: ['LAND-REPAIR-101'], status: 'placed' },
      { interrupted: true, intact: true, held: 'old repair', early: false, removed: true, candidates: ['LAND-REPAIR-101@0.4.21'], supply: 1,
        archived: [['carded', 'old repair']], launched: [], status: 'carded' },
    ];
    return JSON.stringify(results) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify(results) };
  },
}];
