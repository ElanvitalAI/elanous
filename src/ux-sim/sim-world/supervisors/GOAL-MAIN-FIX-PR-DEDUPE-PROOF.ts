// Process lifecycle N/A: setsid, double-fork, sync-busy, reaper, Windows, inherited fd.
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { closeFixed, publishRepair, type Repair } from '../../../land-graph/train/repair-pr.js';
import { nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-FIX-PR-DEDUPE-PROOF',
  title: 'Two main failures share one repair branch and landing closes only its siblings',
  async run(ctx) {
    const root = ctx.universeRoot, now = new Date('2026-12-21T04:15:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    for (const seed of [1, 2]) reportTests(root, 'pregate', now, [`src/cut.test.ts > release seed ${seed} [4ms]`]);
    const rows = await knownTestTick(root, now);
    const { launches, deps } = placeRepair(dir, 'fixture-' + ctx.seed, now);
    const key = /repair-pr.ts publish ([a-f0-9]{24}) /.exec(launches[0] ?? '')?.[1];
    if (!key || rows.length !== 1 || launches.length !== 1) throw Error('Expected a single keyed mission');
    const head = 'a'.repeat(40), pushes: string[] = [], closed: string[] = [];
    let open: Repair[] = [];
    const io = {
      open: () => [...open], check() {},
      push(branch: string) { pushes.push(branch); return head; },
      create(branch: string, body: string) {
        open.push({ number: 27, branch, head, draft: true, body });
        return 27;
      },
      close(p: Repair, reason: string) {
        open = open.filter(row => row.number !== p.number);
        closed.push(p.number + ' ' + reason);
      },
    };
    publishRepair(key, 'evidence', io, 1);
    open[0]!.branch = 'fleet/main-red-recovered';
    publishRepair(key, 'retry', io, 2);
    if (open.length !== 1 || pushes[1] !== 'fleet/main-red-recovered') throw Error('Retry did not push to existing PR');
    nodeHarvest({ ...deps, ports: { ...deps.ports,
      readMission: () => ({ status: 'done', summary: 'CHILD_RESULT ' + rows[0]!.goalId + ' pr=27 head=' + head }),
      prView: () => ({ state: 'OPEN', head, branch: open[0]!.branch, labels: [], isDraft: true }) } });
    open = [{ ...open[0]!, number: 28 }, { ...open[0]!, number: 29, body: 'other repair' }];
    reportTests(root, 'land', now, [], undefined, 27);
    await knownTestTick(root, now, (k, pr) => closeFixed(io, k, pr));
    ctx.recorder.event('land.repair', { pushes, closed });
    return closed.join() === '28 Main failure fixed by #27.' && open[0]?.number === 29
      ? { ok: true } : { ok: false, reason: 'Incorrect sibling cleanup', diff: JSON.stringify(closed) };
  },
}];
