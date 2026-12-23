// REPAIR-ENDS-AS-IT-DID — a goal text that hosts refuse is written again and not carried from host to host, a repair whose pull request landed
// meanwhile is no failure, and the repair of a branch the fleet took over reaches that branch.
// Real: the place, harvest, write and verify nodes, the launch check, the push of HQ between git repositories. Synthetic: the hosts' answers, the
// mission's words and the list of pull requests.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'REPAIR-ENDS-AS-IT-DID', ID = 'LAND-REPAIR-7', BASE = 'a'.repeat(40), PUSHED = 'b'.repeat(40);

const same = (got: unknown, want: unknown): void => assert.deepEqual(got, want, `got ${JSON.stringify(got)}`);

/** Six rounds against hosts that all answer `said`. */
async function refused(root: string, said: string) {
  const w = await world(root, { 7: { branch: 'fleet/seven' } }), answers: Record<string, string> = {};
  Object.assign(w.d().ports, { readBatch: ((_h, batch) => answers[batch] ?? null) satisfies ConductorPorts['readBatch'] });
  for (let i = 0; i < 6; i++) {
    for (const x of w.placed()) answers[x.batch] = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, state: 'refused', summary: said, lane: 'launch' }] });
    await w.harvest();
    for (const node of ['write', 'verify'] as const) await runConductorNode(node, w.d());
  }
  return [w.launches.length, w.log().split('"refused-text-rewritten"').length - 1, w.row().status, w.row().attempts];
}

/** A mission that worked on #7 and names `head`, while GitHub shows the pull request as `state` at `head`. */
function mission(dir: string, state: string, head: string) {
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-24T01:45:00Z'), at = '2026-12-24T01:40:00Z';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
    goals: { [ID]: { id: ID, title: ID, version: 'sim', kind: 'land-repair', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'placed', attempts: 0, at, triedHosts: [], goal: 'Repair.', contract: { core: [{ id: 'C1', claim: 'The check is green', security4: 'none', proof: { kind: 'sim', ref: `fleet/${CELL}`, status: 'new' } }] }, batch: 'b', host: 'h' } },
    batches: { b: { id: 'b', host: 'h', goals: [ID], at, state: 'placed', account: null, executionPath: 'mission', missionId: 'm', missionDoor: 'native', repairHeads: { [ID]: BASE }, goalKinds: { [ID]: 'land-repair' } } } }));
  const ports = { mail: () => true, hosts: () => ['h'],
    readMission: () => ({ status: 'done', id: 'm', summary: `DONE_CONDITION C1 not-measured no receipt yet\nCHILD_RESULT ${ID} pr=7 head=${head}` }),
    prView: () => ({ state, isDraft: false, head, branch: 'fleet/seven', base: 'main', title: 'fleet: a part', body: '', labels: [], isCrossRepository: false }),
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
  nodeHarvest(d);
  const l = readLedger(d), g = l.goals[ID]!;
  return [g.status, l.batches.b!.outcomes?.[0]?.class, g.pr ?? null, !!g.rest];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'A refused text is written again, a landed pull request is no failure, and the repair of a taken-over branch is pushed',
  async run(ctx) {
    const at = (d: string) => join(ctx.universeRoot, d);
    // C1 the text was refused: a second host in the same words, one new text, and then a card. A host at fault is another matter.
    const text = await refused(at('text'), 'principles-lint core-edge-proof @launch · LAND-REPAIR-7: No sim scene imports src/part.ts');
    const host = await refused(at('host'), 'HQ identity unknown — refuse_local_on_hq requires a verified host');
    ctx.recorder.event('refused', { text, host });
    same({ text, host }, { text: [3, 1, 'card', 0], host: [6, 0, 'verified', 0] });
    // The refusal of 12-24 itself: the scene is on main and imports none of the files in conflict. New work is still held to it.
    const proof = { kind: 'sim' as const, ref: `fleet/${CELL}`, status: 'new' as const };
    const contract: GoalContract = { contract: 'goal-contract@1', goal: 'Merge', core: [{ id: 'C1', claim: 'The files merge', security4: 'none', proof }], edges: [{ id: 'E1', case: 'The merge is refused', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'A pull request in conflict', proof }], sim: { device: 'fleet', status: 'exists' } };
    const gap = (id: string) => preflightBatchGoal({ id, goal: id, files: ['src/land-graph/repair-cell.ts', 'src/land-graph/repair-cell.test.ts'], contract }, process.cwd()).error;
    const [repair, fresh] = [gap(ID), gap('NEW-WORK-7')];
    same([repair, /No sim scene imports [\w/.-]+/.exec(fresh ?? '')?.[0]], [null, 'No sim scene imports src/land-graph/repair-cell.ts']);

    // C2 landed while the mission looked at it, landed with its push, and still open without a push
    const ends = { looked: mission(at('looked'), 'MERGED', BASE), pushed: mission(at('pushed'), 'MERGED', PUSHED), open: mission(at('open'), 'OPEN', BASE), closed: mission(at('closed'), 'CLOSED', PUSHED) };
    ctx.recorder.event('missions', ends);
    same(ends, { looked: ['done', 'verified-elsewhere', null, false], pushed: ['done', 'pr', 7, false], open: ['autopsy', 'agent-fail', null, true], closed: ['autopsy', 'agent-fail', null, true] });

    // C3 a seat left its branch at this head and the fleet took it over: the repair is pushed there. A branch nobody left is not touched.
    const taken: unknown[] = [];
    for (const left of [true, false]) {
      const w = await world(at(`left-${left}`), { 7: { branch: 'UX/seven', ready: true } }), was = w.tip('UX/seven'), path = join(w.d().dir, 'ledger.json');
      if (left) writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), orphanArchives: { [ID]: [{ head: was, goal: null }] } }));
      const x = w.placed().find(b => b.kind === 'subagent');
      if (x) { await w.body(x, 'echo repaired >> src/part.py'); await w.harvest(); }
      taken.push([!!x, w.grew(was, 'UX/seven'), w.log().includes('"repair-head-moved"')]);
    }
    same(taken, [[true, true, false], [false, false, false]]);
    return { ok: true };
  },
}];
