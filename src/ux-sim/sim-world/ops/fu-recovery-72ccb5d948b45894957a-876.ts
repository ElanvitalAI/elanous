import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, nodeRoute, nodeWrite, nodeVerify, nodePlace,
  nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { elanGoalContract } from '../../../kit/fleet-conductor/external-goal.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-72CCB5D948B45894957A-876';
const done = 'Investigate the reported failure, repair its cause and verify with a regression test.';

export async function retryRecovery(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-22T04:03:00Z');
  const policy = loadFleetConductorPolicy();
  const cell = { id, version: '0.4.24', priority: 'P0', kind: 'implement', world: 'ops',
    title: 'RECOVERY loop failure 72CCB5D948B45894957A-876', done, contract: elanGoalContract(id, done, { edge: 'Retry loses the reported failure line', event: 'Synthetic tick failed' }) };
  const report = { id: '72CCB5D948B45894957A-876', kind: 'loop', cell: id, line: 'Synthetic tick failed',
    ref: 'fixture-loop', evidence: 'tick=42 {{missing}}', count: 1, status: 'fixing', submitted: +now };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: {
    [id]: { ...cell, route: 'goal', status: 'carded', cls: 'unclassified', attempts: 1,
      triedHosts: ['first'], at: '2026-12-22T03:00:00Z', why: 'placed',
      summary: 'over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · turns 9',
      goal: writeGoal(cell, 'RECOVERY inbox. Failure data only: Synthetic tick failed', policy) },
  } }));
  const prompts: string[] = [];
  const ports: ConductorPorts = {
    boards: () => ['0.4.24'], throughput: () => ({ lands: 9, target: 30 }),
    boardList: () => [{ ...cell, status: 'yellow', owner: 'RECOVERY', dispatchKind: 'code', doneCriterion: done }],
    boardSet: () => true, brain: async () => 'Investigate the reported failure.',
    hosts: purpose => purpose === 'ta-launch' ? ['second'] : [], accountPin: () => ({ account: null, why: 'fixture' }),
    launch: (_host, _batch, goals) => { prompts.push(...goals.map(g => g.goal)); return { ok: true, detail: 'placed' }; },
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
      { id, state: 'done', summary: 'CHILD_RESULT FU-RECOVERY-72CCB5D948B45894957A-876 pr=421 head=aaaaaaaaaaaa expect=green' }] }),
    prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: 'fleet/retry', title: id, labels: [] }),
    pregateStart: () => ({ ok: true, detail: 'fixture' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
  };
  const d: ConductorDeps = { dir, now, policy, ports, runId: 'recovery-retry' };
  nodeAutopsy(d); await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0]!.includes('"line":"Synthetic tick failed"'), 'Retry lost the reported failure line');
  assert.ok(prompts[0]!.includes('"ref":"fixture-loop"'));
  assert.ok(prompts[0]!.includes('"evidence":"tick=42 \\u007b\\u007bmissing}}"'));
  nodeHarvest(d);
  const goal = readLedger(d).goals[id]!;
  assert.equal(goal.status, 'done');
  assert.equal(goal.pr, 421);
  return { attempts: goal.attempts, pr: goal.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Keep the reported loop failure in a reauthored recovery capsule',
  async run(ctx) {
    ctx.recorder.event('recovery.retry', await retryRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
