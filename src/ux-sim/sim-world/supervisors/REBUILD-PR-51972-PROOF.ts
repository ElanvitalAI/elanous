import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueGoalWrite, takeGoalQueue, goalQueueFiles } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodePlace, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { BACKENDS, makeDoor } from './FAILED-GOAL-NEXT-BRAIN.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { takeRepair, type RepairWrite } from '../../../kit/fleet-conductor/external-goal.js';
import { pickMissionBrain, mergeCapsuleSpread } from '../../../kit/fleet-conductor/failed-goal-brain.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as boundaries } from './FAILED-GOAL-NEXT-BRAIN.js';

const id = 'REBUILD-PR-51972-PROOF';
const refusal = 'refused review: missing proof';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The same refusal after a completed repair goes to another brain',
  async run(ctx) {
    const row = { id: 'LAND-REPAIR-51', version: 'sim', kind: 'land-repair', world: 'ops', priority: 'P0', title: 'repair', done: '', route: 'goal' as const, why: '', status: 'routed', attempts: 0, at: '2026-12-22T00:00:00Z', triedHosts: [], ownPrRefused: refusal, repairHead: 'abcdef1' };
    const write: RepairWrite = { op: 'repair', at: '2026-12-22T01:00:00Z', id: row.id, by: 'desk', pr: 51, head: 'abcdef2', prefix: 'LAND-REPAIR-', row };
    const run = (old: Record<string, unknown>, next = write) => {
      const goals: Parameters<typeof takeRepair>[0] = { [row.id]: { ...row, status: 'done', repairBrain: 'agy', ...old } };
      assert.equal(takeRepair(goals, next).at, 'written');
      return goals[row.id]!;
    };
    const repeated = run({ triedBrains: ['codex'] });
    assert.deepEqual(repeated.triedBrains, ['codex', 'agy']);
    const ask = (avoid?: readonly string[]) => avoid?.includes('agy') ? { provider: 'claude' } : { provider: 'agy' };
    assert.deepEqual(pickMissionBrain(repeated, [], ask), { provider: 'claude' });
    assert.deepEqual(mergeCapsuleSpread(undefined, [repeated])?.busy, ['codex', 'agy']);
    assert.equal(run({ ownPrRefused: 'refused review: another finding' }).triedBrains, undefined);
    assert.equal(run({ ownPrRefused: undefined }).triedBrains, undefined);
    assert.equal(run({ repairBrain: undefined }).triedBrains, undefined);
    assert.equal(run({ status: 'failed' }).triedBrains, undefined);
    // Enter via the durable queue, simulate a cut after the ledger save and before
    // queue settlement, then let the real writer, verifier and placement run.
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-placement-'));
    const dir = join(root, 'fleet', 'conductor');
    mkdirSync(dir, { recursive: true });
    const goalId = row.id;
    const contract = simCellContract(goalId);
    const queuedRow = { ...row, contract, title: 'Repair review proof', done: 'The missing review proof is present' };
    const queued: RepairWrite = { ...write, row: queuedRow };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: { ...queuedRow, status: 'done', repairBrain: 'agy' } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: { 'land-repair': 'mission' } }, limited: {} }));
    // Two independent writers use the same lock and the production replay rule.
    const concurrentDir = join(root, 'concurrent', 'conductor');
    mkdirSync(concurrentDir, { recursive: true });
    writeFileSync(join(concurrentDir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: { ...queuedRow, status: 'done', repairBrain: 'agy' } }, batches: {}, pregates: {} }));
    const worker = `
      import { withConductorLock } from ${JSON.stringify(import.meta.resolve('../../../kit/fleet-conductor/external-goal.js'))};
      import { applyGoalWrite } from ${JSON.stringify(import.meta.resolve('../../../kit/fleet-conductor/goal-queue.js'))};
      const [dir, writeText, run] = process.argv.slice(1);
      const write = JSON.parse(writeText);
      for (let i = 0; i < 100; i++) {
        const result = withConductorLock(dir, run, new Date('2026-12-22T01:30:00Z'), 30, ledger => applyGoalWrite(ledger.goals, write));
        if (result.ok) process.exit(0);
        await Bun.sleep(20);
      }
      process.exit(2);
    `;
    const children = ['writer-a', 'writer-b'].map(run => Bun.spawn([process.execPath, '-e', worker, concurrentDir, JSON.stringify(queued), run], { stdout: 'pipe', stderr: 'pipe' }));
    const completed = await Promise.all(children.map(async child => ({ code: await child.exited, error: await new Response(child.stderr).text() })));
    assert.deepEqual(completed, [{ code: 0, error: '' }, { code: 0, error: '' }]);
    const concurrent = JSON.parse(readFileSync(join(concurrentDir, 'ledger.json'), 'utf8'));
    assert.deepEqual(concurrent.goals[goalId].triedBrains, ['agy']);
    assert.equal(concurrent.goals[goalId].previousRepairs.length, 1);
    queueGoalWrite(dir, queued);
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-22T01:30:00Z');
    const door = makeDoor(root, +now, Date.parse('2026-12-26T21:58:00Z'));
    const launches: string[] = [];
    const never = () => { throw Error('unexpected port'); };
    const ports: ConductorPorts = {
      boards: never, throughput: never, boardList: never, boardSet: never, brain: async () => null, pregateStart: never, pregatePoll: never,
      accountPin: never, launch: never, readBatch: never,
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: 'fleet/repair', title: 'Repair proof', labels: [] }), prReady: never, mail: () => true, hosts: () => ['sim-host'], gateway: () => false,
      missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }), readMission: () => ({ status: 'running', id: 'repair-mission' }),
      missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay }, ask),
      launchMission: (_host, _batch, _text, launch) => { launches.push('backend' in launch ? launch.backend ?? launch.agent : launch.agent); return { ok: true, id: 'repair-mission' }; },
    };
    const d: ConductorDeps = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' };
    const beforeCut = readLedger(d);
    const firstTake = takeGoalQueue(dir, beforeCut.goals as Parameters<typeof takeGoalQueue>[1], 10);
    assert.deepEqual(firstTake.taken, [goalId]);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(beforeCut));
    assert.equal(goalQueueFiles(dir), 1);
    const afterCut = readLedger(d);
    const replay = takeGoalQueue(dir, afterCut.goals as Parameters<typeof takeGoalQueue>[1], 10);
    assert.deepEqual(replay.taken, [goalId]);
    assert.deepEqual(afterCut.goals[goalId]!.triedBrains, ['agy']);
    assert.equal(afterCut.goals[goalId]!.previousRepairs?.length, 1);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(afterCut));
    replay.settle();
    assert.equal(goalQueueFiles(dir), 0);
    await nodeWrite(d);
    nodeVerify(d);
    assert.equal(readLedger(d).goals[goalId]!.status, 'verified');
    const placed = nodePlace(d);
    assert.equal(placed.outcome, 'placed', JSON.stringify(placed));
    assert.deepEqual(launches, ['claude']);
    assert.equal(nodePlace(d).outcome, 'none');
    assert.deepEqual(launches, ['claude']);
    assert.deepEqual(await boundaries[0]!.run(ctx), { ok: true });
    return { ok: true };
  },
}];
