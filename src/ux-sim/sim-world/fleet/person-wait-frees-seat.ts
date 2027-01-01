// PERSON-WAIT-FREES-SEAT — A job that waits for a person gives its seat back and goes on from the same place after the answer.
// Drives the real fleet-conductor (pauseGoalForPerson, answerGoalPersonWait, nodeRead, nodePlace, hostBatchRoom, capacityAskOf)
// and handover (personWaitFolderStore, enterPersonWait, answerPersonWait, resumePersonWait) against fake devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answerGoalPersonWait,
  fleetConductorPolicyPath,
  hostBatchRoom,
  loadFleetConductorPolicy,
  nodePlace,
  nodeRead,
  pauseGoalForPerson,
  readLedger,
  releaseLock,
  saveLedger,
  type BatchRow,
  type ConductorDeps,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import {
  answerPersonWait,
  enterPersonWait,
  personWaitFolderStore,
  resumePersonWait,
} from '../../../kit/handover/index.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = 'a'.repeat(40);
const HEAD_1 = '1'.repeat(40);
const HEAD_2 = '2'.repeat(40);

export function makeGoal(id: string, status: GoalRow['status'], nowIso: string, more: Partial<GoalRow> = {}): GoalRow {
  const proof = { kind: 'sim' as const, ref: 'fleet/PERSON-WAIT-FREES-SEAT', status: 'exists' as const };
  const goalText = `Implement ${id}\n\n${contractDocumentBlock({
    contract: 'goal-contract@1',
    goal: id,
    sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim: `Claim ${id}`, security4: 'none', proof }],
    edges: [{ id: 'E1', case: `Edge ${id}`, expect: 'fixed', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `Event ${id}`, proof }],
  })}`;
  return {
    id,
    version: '0.4.27',
    kind: 'implement',
    world: 'fleet',
    priority: 'P0',
    title: `Goal ${id}`,
    done: `Done ${id}`,
    route: 'goal',
    why: 'placed',
    status,
    attempts: 0,
    at: nowIso,
    triedHosts: [],
    goal: goalText,
    ...more,
  };
}

export function makeDeps(
  dir: string,
  state: {
    hosts: string[];
    launched: Array<{ host: string; batchId: string; goals: Array<{ id: string; base?: string; goal: string }> }>;
    releasedPaid: string[];
    nowMs: number;
  },
): ConductorDeps {
  const policy = loadFleetConductorPolicy(fleetConductorPolicyPath());
  return {
    dir,
    runId: `sim-${state.nowMs}`,
    now: new Date(state.nowMs),
    policy,
    ports: {
      hosts: () => state.hosts,
      market: h => (h.startsWith('spot-') ? 'spot' : 'local'),
      preemptible: h => h.startsWith('spot-'),
      gateway: () => false,
      resourceRoom: (h, busy) => ({ cap: 1, left: Math.max(0, 1 - busy), slots: 1, why: `sim ${h}` }),
      accountPin: () => ({ account: 'sim-acct', why: 'ok' }),
      throughput: () => ({ lands: 0, target: 10 }),
      boards: () => ['0.4.27'],
      boardList: () => [],
      boardSet: () => true,
      brain: async () => null,
      readBatch: () => null,
      pregateStart: () => ({ ok: false, detail: 'unused' }),
      pregatePoll: () => null,
      prReady: () => false,
      prView: () => null,
      mail: () => false,
      boardDedup: () => ({ mainLog: '', openPrCells: new Set() }),
      openPrs: () => [],
      releasePaidServer: (host, reason) => { state.releasedPaid.push(`${host}:${reason}`); },
      launch: (host, batchId, goals) => {
        state.launched.push({
          host,
          batchId,
          goals: goals.map(g => ({ id: g.id, base: (g as { base?: string }).base, goal: g.goal })),
        });
        return { ok: true, detail: 'sim' };
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PERSON-WAIT-FREES-SEAT',
    title: 'A job that waits for a person gives its seat back and goes on from the same place after the answer',
    async run(ctx) {
      const fleetDir = join(ctx.universeRoot, 'fleet');
      mkdirSync(fleetDir, { recursive: true });
      const t0 = Date.UTC(2026, 11, 25, 0, 0, 0);
      const t0Iso = new Date(t0).toISOString();

      const shared = {
        hosts: ['spot-paid-1'],
        launched: [] as Array<{ host: string; batchId: string; goals: Array<{ id: string; base?: string; goal: string }> }>,
        releasedPaid: [] as string[],
        nowMs: t0,
      };
      const deps = () => makeDeps(fleetDir, shared);

      // Seed ledger with GOAL-1 running on paid server spot-paid-1, holding a batch body and a lent seat.
      const initLedger: Ledger = {
        goals: {
          'GOAL-1': makeGoal('GOAL-1', 'placed', t0Iso, { host: 'spot-paid-1', batch: 'b-1' }),
        },
        batches: {
          'b-1': {
            id: 'b-1',
            host: 'spot-paid-1',
            market: 'spot',
            goals: ['GOAL-1'],
            at: t0Iso,
            state: 'placed',
            account: 'sim-acct',
            executionPath: 'capsule',
            hostClass: 'spot',
          } as BatchRow,
        },
        lent: {
          s1: {
            seat: 's1',
            host: 'spot-paid-1',
            residence: 'r-spot-1',
            captain: 'GOAL-1',
            batch: 'b-1',
            places: 1,
            epoch: 1,
            at: t0Iso,
            until: t0 + 600_000,
            end: t0 + 1_200_000,
          },
        },
        lentEpoch: 1,
        pregates: {},
        hostHolds: {},
      };
      saveLedger(deps(), initLedger);

      // Before pause: 1 placed slot + 1 lent seat = 2 occupied on spot-paid-1
      assert.equal(hostBatchRoom(deps(), readLedger(deps()), 'spot-paid-1').placed, 2);

      // 1. Pause GOAL-1 for human input
      const paused = await pauseGoalForPerson(deps(), 'GOAL-1', {
        question: 'Approve staging deploy?',
        saved: {
          base: BASE,
          head: HEAD_1,
          branch: 'park/GOAL-1/111111111111',
          host: 'spot-paid-1',
          note: { plan: 'step 4 of 6' },
        },
      });
      assert.equal(paused.ok, true);
      if (paused.ok) {
        assert.equal(paused.freedBody, true);
        assert.equal(paused.freedSeats, 1);
        assert.equal(paused.freedPaidServer, 'spot-paid-1');
      }

      // C2: While it waits, no body, seat, or paid server is held for it.
      const lWait = readLedger(deps());
      assert.equal(lWait.goals['GOAL-1']?.status, 'waiting-person');
      assert.equal(lWait.batches['b-1']?.state, 'harvested');
      assert.equal(Object.keys(lWait.lent ?? {}).length, 0);
      assert.equal(hostBatchRoom(deps(), lWait, 'spot-paid-1').placed, 0);
      assert.equal(hostBatchRoom(deps(), lWait, 'spot-paid-1').left, 1);
      assert.deepEqual(shared.releasedPaid, ['spot-paid-1:waiting-person:GOAL-1']);

      // Also verify nodeRead with 0 free hosts does NOT ask for paid capacity for a waiting-person goal.
      shared.hosts = [];
      shared.nowMs += 1000;
      await nodeRead(deps());
      releaseLock(deps());
      const candidates = JSON.parse(readFileSync(join(fleetDir, 'candidates.json'), 'utf8')) as {
        capacity: { queued: number; ask: unknown };
      };
      assert.equal(candidates.capacity.queued, 0);
      assert.equal(candidates.capacity.ask, null);

      // Empty answer must be refused (failure is not a success).
      const emptyAns = await answerGoalPersonWait(deps(), 'GOAL-1', '   ');
      assert.equal(emptyAns.ok, false);

      // C1: Answer arrives -> nodeRead + nodePlace resumes GOAL-1 from the same saved place.
      shared.hosts = ['spot-paid-1'];
      shared.nowMs += 1000;
      const ans1 = await answerGoalPersonWait(deps(), 'GOAL-1', 'yes, deploy');
      assert.equal(ans1.ok, true);

      shared.nowMs += 1000;
      await nodeRead(deps());
      releaseLock(deps());
      const lResumed = readLedger(deps());
      assert.equal(lResumed.goals['GOAL-1']?.status, 'verified');
      assert.equal(lResumed.goals['GOAL-1']?.resumedFrom?.head, HEAD_1);

      shared.nowMs += 1000;
      await nodePlace(deps());
      assert.equal(shared.launched.length, 1);
      assert.equal(shared.launched[0]?.goals[0]?.id, 'GOAL-1');
      // Saved work starts again by its commit, never by a branch that another server may not have.
      assert.equal(shared.launched[0]?.goals[0]?.base, HEAD_1);
      assert.ok(shared.launched[0]?.goals[0]?.goal.includes('Person answer: yes, deploy'));

      // E1: Answer received after a restart still resumes the job exactly once.
      shared.nowMs += 1000;
      const tRestartIso = new Date(shared.nowMs).toISOString();
      const l2 = readLedger(deps());
      l2.goals['GOAL-2'] = makeGoal('GOAL-2', 'placed', tRestartIso, { host: 'spot-paid-1', batch: 'b-2' });
      l2.batches['b-2'] = {
        id: 'b-2',
        host: 'spot-paid-1',
        market: 'spot',
        goals: ['GOAL-2'],
        at: tRestartIso,
        state: 'placed',
        account: 'sim-acct',
        executionPath: 'capsule',
        hostClass: 'spot',
      } as BatchRow;
      saveLedger(deps(), l2);

      const paused2 = await pauseGoalForPerson(deps(), 'GOAL-2', {
        question: 'Confirm migration?',
        saved: { base: BASE, head: HEAD_2, branch: 'park/GOAL-2/222222222222', host: 'spot-paid-1' },
      });
      assert.equal(paused2.ok, true);

      // Simulate restart: brand-new state & deps pointing to the same fleetDir.
      const afterRestart = {
        hosts: ['spot-paid-2'],
        launched: [] as Array<{ host: string; batchId: string; goals: Array<{ id: string; base?: string; goal: string }> }>,
        releasedPaid: [] as string[],
        nowMs: shared.nowMs + 5000,
      };
      const restartDeps = () => makeDeps(fleetDir, afterRestart);

      const ans2 = await answerGoalPersonWait(restartDeps(), 'GOAL-2', 'confirmed');
      assert.equal(ans2.ok, true);
      // Duplicate answer must be refused.
      const dupAns2 = await answerGoalPersonWait(restartDeps(), 'GOAL-2', 'confirmed');
      assert.equal(dupAns2.ok, false);
      assert.equal(dupAns2.already, 'answered');

      afterRestart.nowMs += 1000;
      await nodeRead(restartDeps());
      releaseLock(restartDeps());
      await nodePlace(restartDeps());
      assert.equal(afterRestart.launched.length, 1);
      assert.equal(afterRestart.launched[0]?.goals[0]?.id, 'GOAL-2');
      assert.equal(afterRestart.launched[0]?.goals[0]?.base, HEAD_2);

      // Second restart & repeated resume attempt: must NOT resume again.
      afterRestart.nowMs += 1000;
      await nodeRead(restartDeps());
      releaseLock(restartDeps());
      await nodePlace(restartDeps());
      assert.equal(afterRestart.launched.length, 1);

      // Direct handover person-wait concurrency & corrupt-file check.
      const hwStore = personWaitFolderStore(join(ctx.universeRoot, 'hw-waits'));
      const hwLock = join(ctx.universeRoot, 'hw-locks');
      let hwStarts = 0;
      let hwOwner = 1;
      await enterPersonWait(hwStore, {
        work: 'job-concurrent',
        question: 'Proceed?',
        turn: 1,
        at: t0,
        saved: { work: 'job-concurrent', base: BASE, head: HEAD_1, turn: 1, at: t0 },
      });
      assert.equal(answerPersonWait(hwStore, 'job-concurrent', 'go', t0 + 10).ok, true);
      const [rA, rB] = await Promise.all([
        resumePersonWait(hwStore, 'job-concurrent', {
          now: () => t0 + 20,
          lockDir: hwLock,
          place: () => 'seat-a',
          own: (_w, turn) => (hwOwner === turn ? ++hwOwner : null),
          start: () => { hwStarts++; return true; },
        }),
        resumePersonWait(hwStore, 'job-concurrent', {
          now: () => t0 + 20,
          lockDir: hwLock,
          place: () => 'seat-b',
          own: (_w, turn) => (hwOwner === turn ? ++hwOwner : null),
          start: () => { hwStarts++; return true; },
        }),
      ]);
      assert.equal(hwStarts, 1);
      assert.equal([rA.ok, rB.ok].filter(Boolean).length, 1);

      // Corrupt wait file reads as null (failure is not a success).
      writeFileSync(join(ctx.universeRoot, 'hw-waits', 'broken-job.json'), '{not-json');
      assert.equal(hwStore.read('broken-job'), null);

      ctx.recorder.event('person-wait-frees-seat', {
        c1: true,
        c2: true,
        e1: true,
        concurrentStarts: hwStarts,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 100 });
      return { ok: true };
    },
  },
];
