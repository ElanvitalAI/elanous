// Exercise the actual repair owner with a fake PR reader and launch device.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairOwnerPolicy, repairOwnerHandlers, type CoreRepair, type OwnerOutcome, type RepairCardRow, type RepairOwnerPorts } from '../../../land-graph/review-reject-owner.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { routeRepairConflict } from '../../../cli/land-graph-cli.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { executeHeadMove, runHeadMoveJob } from '../../../land-graph/smart-merge/head-move.js';
import { runSmartMergeGraph } from '../../../land-graph/smart-merge/body.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { boundaries, cloneLand, envOf, makeWorld } from '../land/smart-merge-graph.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-START-ON-CONFLICT', title: 'Conflicting failed PR waits before repair',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-conflict-'));
    try {
      const w = makeWorld({ ...ctx, universeRoot: root }, 'repair-conflict');
      w.write('shared.ts', 'export const base = 0;\n'); w.commit('base'); w.push('main');
      w.branch('fleet/a', 'main'); w.write('shared.ts', 'export const own = 1;\n');
      const oldHead = w.commit('failed change'); w.push('fleet/a');
      w.branch('main', 'main'); w.write('shared.ts', 'export const upstream = 2;\n');
      const main = w.commit('main advances'); w.push('main'); cloneLand(w);
      const info: PrInfo = { number: 123, head: oldHead, base: 'main', draft: false, state: 'OPEN', title: 'fix: a', author: 'sim', files: ['shared.ts'], headRef: 'fleet/a' };
      let repair: CoreRepair = { pr: 123, head: info.head, info, failAt: '2026-12-20T00:00:00Z', reasons: ['Core defects', 'core: broken'] };
      let live: PrInfo | null = { ...info, headMove: 'CONFLICTING' };
      const org = join(root, 'federation.yaml'); writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const now = () => new Date('2026-12-24T00:00:00Z');
      const store = fileDeskStore(join(root, 'gate-desk'), () => now().getTime());
      // The old rule submitted a local land-finisher; the same repair gate now reserves an offload.
      const desk = finisherDesk(store, loadJobKinds(), () => now().getTime(), root, w.land);
      const deps = { stateRoot: root, finisherDesk: desk, now, org: { path: org } } as LandDeps;
      const rows: RepairCardRow[] = []; const owners: OwnerOutcome[] = []; let launches = 0;
      const ports: RepairOwnerPorts = {
        policy: loadRepairOwnerPolicy, cellsOf: () => [], cellStatus: () => 'yellow', liveHolder: () => null,
        repairCard: () => ({ stage: null, rounds: 0 }), recordCard: row => { rows.push(row); return { id: 'row' }; },
        prNow: async () => live, close: async () => true,
        conflict: pr => routeRepairConflict(deps, w.land, pr),
        launch: (_argv, _goal, log) => {
          launches++; writeFileSync(log, 'started');
          // The external worker produces and pushes its repair on the requested branch.
          w.git(['fetch', '-q', 'origin', 'fleet/a']); w.git(['checkout', '-q', 'fleet/a']); w.git(['reset', '-q', '--hard', 'FETCH_HEAD']);
          w.write('repair.txt', 'core finding fixed\n'); w.commit('repair'); w.push('fleet/a');
          return { ok: true, pid: 1 };
        },
      };
      const tick = async () => {
        const h = repairOwnerHandlers({ ports, stateRoot: root, now: () => new Date('2026-12-24T00:00:00Z'), repairs: () => [repair], owners });
        const c = {} as Parameters<typeof h[string]>[0];
        await h['review-reject-owner-plan']!(c); await h['review-reject-owner-act']!(c);
      };
      await tick();
      const conflict = { launches, rows: rows.length, why: owners.at(-1)?.why };
      await tick(); // A second owner run must reuse the submitted head-move job.
      live = { ...info }; await tick();
      const unknown = { launches, rows: rows.length, why: owners.at(-1)?.why };
      live = null; await tick();
      const unread = { launches, rows: rows.length, why: owners.at(-1)?.why };
      const jobs = store.list().filter(j => j.params.observed);
      if (jobs.length !== 1) return simWorldFailure(`smart merge jobs: ${jobs.length} (want 1)`);
      const job = jobs[0]!; const queued = finisherCandidates(job)[0]!.pr;
      const { b } = boundaries(w, { 123: 'fleet/a' });
      await runHeadMoveJob(root, queued, Number(job.params.observed), () => now().getTime(), async () => ({ ...info, headMove: 'CONFLICTING' }), () => false,
        async pr => executeHeadMove(root, pr, Number(job.params.observed), () => now().getTime(),
          () => runSmartMergeGraph(123, { ...envOf(w), expectedHead: oldHead }, b, loadSmartMergeGraphPolicy(), { root: join(root, 'graph') }), () => false));
      const newHead = w.remoteHead('fleet/a');
      const parents = w.git(['show', '-s', '--format=%P', newHead], w.land).split(' ');
      live = { ...info, head: newHead, mergeableNow: true };
      repair = { ...repair, head: newHead, info: live }; await tick();
      const clean = { launches, rows: rows.map(row => row.status) };
      const repairedHead = w.remoteHead('fleet/a');
      const repairParent = w.git(['show', '-s', '--format=%P', repairedHead]);
      ctx.recorder.event('repair-conflict', { conflict, unknown, unread, clean, moved: newHead !== oldHead, parents, repairParent });
      if (newHead === oldHead || parents[0] !== oldHead || parents[1] !== main) return simWorldFailure(`smart merge did not push a merge commit: ${newHead} ${parents.join(' ')}`);
      if (repairedHead === newHead || repairParent !== newHead) return simWorldFailure(`repair did not push after merge: ${repairedHead} ${repairParent}`);
      if (JSON.stringify(conflict) !== JSON.stringify({ launches: 0, rows: 0, why: 'PR conflicts with main — nothing launched' })) return simWorldFailure(`conflict: ${JSON.stringify(conflict)}`);
      if (JSON.stringify(unknown) !== JSON.stringify({ launches: 0, rows: 0, why: 'PR mergeability is unknown — nothing launched' })) return simWorldFailure(`unknown: ${JSON.stringify(unknown)}`);
      if (JSON.stringify(unread) !== JSON.stringify({ launches: 0, rows: 0, why: 'PR state could not be read — nothing launched' })) return simWorldFailure(`unread: ${JSON.stringify(unread)}`);
      if (JSON.stringify(clean) !== JSON.stringify({ launches: 1, rows: ['launching', 'launched'] })) return simWorldFailure(`clean: ${JSON.stringify(clean)}`);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
