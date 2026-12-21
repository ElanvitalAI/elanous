import assert from 'node:assert/strict';
import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { hotRecords, readHotRows } from '../../../kit/feature-overlap/hot-record.js';
import { runningFleet } from '../../../kit/feature-overlap/inventory.js';
import { overlapPeersOf } from '../../../kit/feature-overlap/index.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runFleetBatch } from '../../../worker/fleet-batch.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export async function replay(root: string) {
  const w = world({ universeRoot: root } as SimWorldScenarioContext, 'placement', { goals: 2, mission: true });
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(w.d.dir, 'execution.json'), join(dir, 'execution.json'));
  const ledger = readLedger(w.d);
  const path = 'src/shared.ts';
  for (const g of Object.values(ledger.goals)) g.files = [path];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  const now = w.d.now.getTime();
  const prs = [1, 2, 3].map(number => ({ number, headRefOid: String(number).repeat(40), files: [{ path }],
    updatedAt: new Date(0).toISOString(), isDraft: number === 2, author: { login: 'actor-' + number } }));
  const train = liveDeps(root, undefined, {
    snapshot: () => ({ repo: root, prs: [], openPrs: prs, complete: true, gitSnapshot: null }),
    git: () => ({ status: 1, out: '' }), now: () => now,
  });
  async function tick() {
    await train.listPrs();
    const result = await train.overlap!(now, () => {});
    assert(result);
    return result.map;
  }
  const map = await tick();
  assert.equal(map.edges.filter(e => e.level === 'strong' && e.next === 'record-only' && e.files.includes(path)).length, 3);
  assert.deepEqual(overlapPeersOf(map, 1), [2, 3]);
  assert(map.suspects.some(s => s.node.pr === 2), 'idle draft remains eligible for triage');
  const rows = readHotRows(root);
  assert.equal(rows.filter(r => r.kind === 'alert' && r.lead === 1).length, 2);
  const prompts: string[] = [];
  const placement = nodePlace({ ...w.d, dir, ports: { ...w.d.ports, hosts: purpose => w.d.ports.hosts(purpose), launchMission: (_h, id, prompt) => {
    prompts.push(prompt); return { ok: true, id };
  } } });
  assert.equal(prompts.length, 1, JSON.stringify(placement));
  assert.match(prompts[0]!, /Overlap at start.*"pr":3.*src\/shared.ts/);
  const next = await tick();
  assert(next.edges.some(e => e.a === 'fleet:CELL-0' && e.b === 'pr:1'));
  assert(readHotRows(root).some(r => r.kind === 'predict' && r.cell === 'fleet:CELL-0'));
  const unchanged = readHotRows(root);
  await tick();
  assert.deepEqual(readHotRows(root), unchanged);
  prs[2] = { ...prs[2]!, headRefOid: 'a'.repeat(40), files: [{ path: 'src/other.ts' }] };
  assert.deepEqual(overlapPeersOf(await tick(), 1), [2]);
  prs.pop();
  await tick();
  assert.equal(hotRecords(readHotRows(root)).get('pr:3')?.closed, true);

  const starts: string[] = [];
  const batch = await runFleetBatch({ overlapRoot: root, host: host(16), policy: POLICY, kind: 'child-harness',
    goals: [{ goal: 'repair', pr: 1 }, { goal: 'extend', files: [path] }], fleet: {
      async spawn(req) {
        if (runningFleet(root, now).some(n => n.id.startsWith('batch:') && n.files.includes(path))) starts.push(req.goal!);
        return { ok: false, refused: 'stop after observing startup', selection: null };
      },
      async collect() { throw Error('unexpected collect'); }, async stop() { throw Error('unexpected stop'); },
    } });
  assert.equal(batch.plan.lanes.length, 1);
  assert.equal(starts.length, 2);
  assert.match(starts[0]!, /"pr":2/);
  assert(!runningFleet(root, now).some(n => n.id.startsWith('batch:')));
  return { prompts, starts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OVERLAP-MAP-INPUTS-FLEET-PR-PROOF',
  title: 'Three open PRs alert and the dispatcher shares their paths at worker start',
  async run(ctx) {
    try { ctx.recorder.event('overlap.start', await replay(ctx.universeRoot)); return { ok: true }; }
    catch (e) { return simWorldFailure(String(e)); }
  },
}];
