// Several hundred follow-up cells promise the same two things of the fleet conductor: the goal is placed again after its first body
// failed, and an open PR of it is harvested. This is that check, through the shipped place, harvest and autopsy steps, for one goal id.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { BACKENDS, makeDoor } from '../supervisors/FAILED-GOAL-NEXT-BRAIN.js';
import type { SimWorldScenarioContext } from '../types.js';

/** The rest of the fleet: finished work beside the goal. Alone in the ledger, one failure would be the failure of the whole fleet,
 *  which holds the goal until that cause is repaired. */
export const OTHER_FINISHED_WORK = { 'fc-other': { id: 'fc-other', state: 'done', host: 'other-host', executionPath: 'capsule', finishedAt: '2026-12-21T00:00:00.000Z',
  goals: Array.from({ length: 9 }, (_, i) => `OTHER-${i}`), outcomes: [] } };

export function failedGoalPlacedAgainThenHarvested(ctx: SimWorldScenarioContext, id: string): void {
  const now = new Date('2026-12-22T01:30:00Z');
  const root = join(ctx.universeRoot, 'placed-again');
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const loaded = loadFleetConductorPolicy();
  const goal: GoalRow = { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified',
    attempts: 0, at: now.toISOString(), triedHosts: [], files: ['src/kit/fleet-conductor/goal-queue.ts'], goal: 'Repair the recorded failure.' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: OTHER_FINISHED_WORK, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: 'capsule' }, spot: { implement: 'mission' } }, limited: {} }));
  const door = makeDoor(root, +now, Date.parse('2026-12-26T21:58:00Z'));
  const head = 'b'.repeat(40);
  let output: string | null = null, launches = 0;
  const never = () => { throw new Error('unexpected port'); };
  const ports = {
    boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never,
    prView: () => ({ state: 'OPEN', head, branch: 'fleet/recovery', isDraft: true }), prReady: () => true, mail: () => true,
    hosts: () => ['sim-host'], gateway: () => false, readBatch: () => output,
    findEvidence: () => ({ files: ['src/kit/fleet-conductor/goal-queue.ts'], notes: ['A failed body must be placed again.'] }),
    launch: () => { launches++; return { ok: true, detail: 'launched' }; },
    accountPin: (host, spread) => accountPinFor(false, loaded.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay: () => ({ why: 'no relay' }) }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
    missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }),
  } as ConductorPorts;
  const deps: ConductorDeps = { now, dir, policy: { ...loaded, yield: { ...loaded.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' };
  assert.equal(nodePlace(deps).outcome, 'placed');
  assert.equal(launches, 1);
  // The first body fails without a commit.
  output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'failed', summary: 'repair: no commit reached' }] });
  nodeHarvest(deps);
  assert.equal(readLedger(deps).goals[id]!.status, 'autopsy');
  nodeAutopsy(deps);
  output = null;
  const next = { ...deps, now: new Date(+now + 60_000) };
  assert.equal(nodePlace(next).outcome, 'placed', `${id} was not placed again after its first body failed`);
  assert.equal(readLedger(next).goals[id]!.status, 'placed');
  assert.equal(launches, 2, `${id} was not started a second time`);
  // The second body leaves an open PR, and the harvest takes exactly that one.
  output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=123 head=${head.slice(0, 12)} expect=green` }] });
  nodeHarvest(next);
  const final = readLedger(next).goals[id]!;
  assert.equal(final.pr, 123, `the open PR of ${id} was not harvested`);
  assert.equal(final.status, 'done');
  ctx.recorder.event('goal.placed-again', { id, launches, pr: final.pr ?? null });
}
