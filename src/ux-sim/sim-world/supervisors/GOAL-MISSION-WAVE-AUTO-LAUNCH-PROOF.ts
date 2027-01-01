import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeRead, nodeRoute, nodeWrite, nodeVerify, readLedger,
  type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { verifyGoal } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import type { SimWorldScenario } from '../types.js';

type Status = 'running' | 'unreachable' | 'failed' | 'done' | 'throws' | 'receiptless' | 'receiptless-done';
export async function launchWave(root: string, initial: Status = 'running', recovery: 'running' | 'done' = 'running') {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const loaded = loadFleetConductorPolicy();
  const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
  const now = new Date();
  const goals: Record<string, GoalRow> = {};
  // Deliberately shuffled insertion order: launch order must come from the persisted roster ranks.
  for (const rank of [4, 1, 3, 0, 2]) {
    const id = `WAVE-${rank}`;
    const contract = simCellContract(id);
    contract.core[0]!.security4 = 'unknown';
    const g: GoalRow = { id, title: `Implement ${id}`, version: rank < 3 ? 'current' : 'next', kind: 'implement',
      world: 'supervisors', priority: 'P0', route: 'goal', done: 'Synthetic event reaches the real entry point',
      why: '', status: 'written', attempts: 0, at: now.toISOString(), triedHosts: [], rosterRank: rank, contract };
    goals[id] = g;
  }
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'wave', paths: { local: { implement: 'mission' }, spot: {}, fixed: {} }, limited: {} }));
  const pads = ['pad-a', 'pad-b', 'pad-c'];
  const launches: Array<{ host: string; id: string }> = [];
  const reads: string[] = [];
  let status = initial;
  const unexpected = (): never => { throw Error('Unexpected external port'); };
  const ports: ConductorPorts = {
    boards: () => ['current', 'next'], throughput: () => ({ lands: 0, target: 30 }),
    boardList: version => Object.values(goals).filter(g => g.version === version).map(g => ({
      id: g.id, title: g.title, status: 'yellow', priority: 'P0', doneCriterion: g.done, contract: g.contract,
    })),
    roster: () => ['WAVE-0', 'WAVE-1', 'WAVE-2', 'WAVE-3', 'WAVE-4'],
    boardSet: unexpected, brain: async () => null,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected, prView: () => null,
    hosts: admittedWorkers(pads, { 'pad-a': 0.1, 'pad-b': 0.2, 'pad-c': 0.3 }),
    batchHost: host => ({ hostname: host, cpus: 16, load1: 2, totalRamMb: 65536, freeRamMb: 60000 }),
    preemptible: () => false, market: () => 'local',
    accountPin: () => ({ account: null, why: 'synthetic world' }), readBatch: unexpected, launch: unexpected,
    missionAvailable: () => ({ door: 'native', why: 'Mirror and pad preparation verified' }),
    launchMission: (host, batch, text) => {
      const id = /CHILD_RESULT (WAVE-\d)/.exec(text)?.[1];
      assert(id);
      assert.deepEqual(verifyGoal(id, text, policy), [], 'A lint violation must never reach the pad');
      assert(text.includes('always-ratchets.test.ts') && text.includes('ci-isolation-hardcode-gate.ts'));
      assert(text.includes('expect JSON row') && text.includes('$TMPDIR'));
      launches.push({ host, id });
      return initial.startsWith('receiptless') ? { ok: true } : { ok: true, id: batch };
    },
    readMission: (_host, batch, id) => {
      reads.push(batch);
      assert.equal(id, initial.startsWith('receiptless') ? undefined : batch, 'Verify using the returned mission locator');
      if (status === 'receiptless') return { status: 'running', id: batch };
      if (status === 'receiptless-done') return { status: 'done', id: batch, summary: 'Finished before first poll' };
      if (status === 'throws') throw Error('Status transport failed');
      if (status === 'unreachable') return { unreachable: 'Status transport unavailable' };
      if (status === 'running') return { status, id };
      return { status, summary: status === 'failed' ? 'Pad refused the mission' : 'Finished before first poll' };
    },
  };
  const d: ConductorDeps = { dir, now, runId: 'wave', policy, ports };
  await nodeRead(d);
  nodeRoute(d);
  await nodeWrite(d);
  const authored = readLedger(d);
  assert.equal(Object.keys(authored.goals).length, 5);
  authored.goals['WAVE-0']!.goal = authored.goals['WAVE-0']!.goal!.split('\n## CONTRACT')[0];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(authored));
  assert.equal(nodeVerify(d).outcome, 'pass');
  const result = nodePlace(d);
  const ledger = readLedger(d);
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
  assert.equal(events().filter(e => e.kind === 'goal-contract-restored').length, 1);
  assert.deepEqual(launches.map(x => x.id), ['WAVE-0', 'WAVE-1', 'WAVE-2', 'WAVE-3', 'WAVE-4']);
  assert.equal(new Set(launches.map(x => x.host)).size, 3);
  assert.equal(reads.length, 5);
  const confirmed = initial === 'running' || initial === 'done' || initial.startsWith('receiptless');
  assert.equal(result.outcome, confirmed ? 'placed' : 'none');
  assert.equal(events().filter(e => e.kind === 'placed').length, confirmed ? 5 : 0);
  assert.equal(Object.values(ledger.batches).filter(b => b.missionVerifiedAt).length, confirmed ? 5 : 0);
  assert.equal(events().filter(e => e.kind === 'mission-launch-verify').length, 5);
  nodePlace(d);
  assert.equal(launches.length, 5, 'An uncertain acknowledgement must not launch twice');
  if (!confirmed && initial !== 'failed') {
    assert(events().filter(e => e.kind === 'mission-launch-verify').every(e => e.why.length > 0));
    status = recovery;
    nodeHarvest(d);
    assert.equal(events().filter(e => e.kind === 'placed').length, 5);
    nodeHarvest(d);
    assert.equal(events().filter(e => e.kind === 'placed').length, 5, 'Confirmation is recorded once');
  }
  if (initial === 'running') {
    const legacy = readLedger(d);
    for (const batch of Object.values(legacy.batches)) delete batch.missionVerifiedAt;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(legacy));
    nodeHarvest(d);
    assert.equal(events().filter(e => e.kind === 'placed').length, 5, 'Legacy receipts must not double count');
  }
  if (initial === 'failed') {
    nodeHarvest(d);
    assert.equal(events().filter(e => e.kind === 'placed').length, 0);
    assert(Object.values(readLedger(d).goals).every(g => g.status === 'autopsy' && g.summary === 'Pad refused the mission'));
  }
  return { launches, confirmed, events: events().length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-WAVE-AUTO-LAUNCH-PROOF',
  title: 'Roster-ranked mission wave restores omitted contracts and verifies launch status',
  async run(ctx) {
    for (const status of ['running', 'unreachable', 'failed', 'done', 'throws', 'receiptless', 'receiptless-done'] as const)
      ctx.recorder.event(status, await launchWave(join(ctx.universeRoot, status), status));
    ctx.recorder.event('completed-on-recovery', await launchWave(join(ctx.universeRoot, 'recovery'), 'unreachable', 'done'));
    return { ok: true };
  },
}];
