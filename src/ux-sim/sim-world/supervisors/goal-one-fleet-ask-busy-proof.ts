// GOAL-ONE-FLEET-ASK-BUSY-PROOF — A busy fleet conductor neither spends the launch receipt nor drops a plain goal.
// Walks the real `harness ask --substrate fleet` CLI door and `conductorOverflowFleet` against a synthetic conductor lock and host census.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { LAUNCH_DOOR_RECEIPT_ENV, launchRequestId, openLaunchRequestDoor } from '../../../execution-loop/launch-gate.js';
import { installHarnessCliCommand } from '../../../harness/harness-cli-command.js';
import { conductorOverflowFleet, elanGoalId } from '../../../kit/fleet-conductor/external-goal.js';
import { goalQueueFiles, waitingGoals } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import * as fleetModule from '../../../self-dev/harness-ask-fleet.js';
import type { WorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-FLEET-ASK-BUSY-PROOF',
    title: 'A busy fleet conductor neither spends the launch receipt nor drops a plain goal',
    async run(ctx) {
      const root = ctx.universeRoot;
      const t0 = Date.parse('2026-12-23T08:00:00Z');
      const conductorDir = join(root, 'loop-agents', 'fleet-conductor');
      const lockPath = join(conductorDir, 'conductor.lock');
      const holdLock = (at: number): void => {
        mkdirSync(conductorDir, { recursive: true });
        writeFileSync(lockPath, JSON.stringify({ run: 'conductor-live', at: new Date(at).toISOString() }));
      };

      // --- Part 1: `eln harness ask <goal> --substrate fleet` launch receipt lifecycle ---
      const makeGoal = (title: string): string => [
        `# ${title}`,
        '',
        '## 골 계약',
        '### 완료선',
        '- M1: Prove fleet ask door behavior · 증거: sim',
        '### 범위 밖=FU',
        '- 없음',
        '### 검증 예산',
        '- 원격 1 · pregate 1',
        '### 판정',
        '- 등급: T1 · 판정자: 1 · 보안: 불필요',
        '### 라운드 상한',
        '- r3/r5',
        '',
      ].join('\n');
      const goalPath = join(root, 'GOAL-fleet-ask.md');
      const goalBody = makeGoal('Fleet ask goal');
      writeFileSync(goalPath, goalBody);
      const reqId = launchRequestId(goalBody);

      const previousDoorMode = process.env.ELANOUS_LAUNCH_DOOR_MODE;
      const previousExitCode = process.exitCode;
      process.env.ELANOUS_LAUNCH_DOOR_MODE = 'shadow';
      setElanousConfigDir(root);

      const door = openLaunchRequestDoor({ root, source: 'cli-harness-ask' });
      const planSpy = spyOn(fleetModule, 'liveAskFleetPlan').mockImplementation(async (requested) =>
        requested === 'fleet'
          ? { substrate: 'fleet', host: 'pad-1', why: 'explicit fleet · remote candidate pad-1 (worker census)' }
          : { substrate: requested });
      let submitBehavior: 'busy' | 'accept' | 'slow-accept' = 'busy';
      let submitCalls = 0;
      const submitSpy = spyOn(fleetModule, 'submitAskFleet').mockImplementation(async () => {
        submitCalls += 1;
        if (submitBehavior === 'busy') {
          return { ok: false, refused: 'busy: conductor run conductor-live holds the ledger', selection: null };
        }
        if (submitBehavior === 'slow-accept') {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return { ok: true, workerId: `conductor:ELAN-ASK-RUN-${submitCalls}`, driver: 'conductor', selection: { target: 'conductor', reason: 'queued' } };
      });

      const runAskFleet = async (extraArgs: readonly string[] = []) => {
        process.exitCode = 0;
        const program = new Command().exitOverride();
        installHarnessCliCommand(program, {
          registerSink: async () => {},
          resolveSurface: async () => 'harness',
          ask: async () => {},
          launchGate: {
            readBudget: async () => ({ action: 'proceed', reasons: ['within budget'] }),
            activeRuns: () => [],
            launchDoor: door,
          },
        });
        await program.parseAsync(['node', 'elanous', 'harness', 'ask', goalPath, '--substrate', 'fleet', '--json', ...extraArgs]);
        return process.exitCode ?? 0;
      };

      try {
        // 1a. Busy refusal must NOT spend the receipt; retry must succeed and then spend it.
        submitBehavior = 'busy';
        const rcBusy = await runAskFleet();
        assert.equal(rcBusy, 1, 'busy fleet must exit non-zero');
        assert.equal(submitCalls, 1);
        assert.equal(door.rows(reqId).some((r) => r.event === 'consumed'), false, 'refusal must not record consumed');
        assert.equal(existsSync(join(root, 'harness', 'launch-requests', 'receipts', `${reqId}.json`)), false, 'refusal must not leave receipt file');
        ctx.recorder.event('fleet-ask-busy-left-unconsumed', { reqId });

        submitBehavior = 'accept';
        const rcOk = await runAskFleet();
        assert.equal(rcOk, 0, 'retry after busy refusal must succeed');
        assert.equal(submitCalls, 2);
        assert.equal(door.rows(reqId).filter((r) => r.event === 'consumed').length, 1, 'accepted launch spends receipt once');

        // A third attempt after acceptance is still blocked as duplicate.
        const rcDup = await runAskFleet();
        assert.equal(rcDup, 3, 'duplicate after accepted fleet launch must be blocked');
        assert.equal(submitCalls, 2, 'duplicate must not reach submitAskFleet');

        // 1b. Two concurrent launches of a fresh request at the same moment end in one goal.
        const concurrentGoalPath = join(root, 'GOAL-fleet-concurrent.md');
        const concurrentBody = makeGoal('Concurrent fleet ask');
        writeFileSync(concurrentGoalPath, concurrentBody);
        const concurrentReqId = launchRequestId(concurrentBody);
        submitCalls = 0;
        submitBehavior = 'slow-accept';
        const runConcurrent = async () => {
          const p = new Command().exitOverride();
          installHarnessCliCommand(p, {
            registerSink: async () => {},
            resolveSurface: async () => 'harness',
            ask: async () => {},
            launchGate: {
              readBudget: async () => ({ action: 'proceed', reasons: ['within budget'] }),
              activeRuns: () => [],
              launchDoor: door,
            },
          });
          await p.parseAsync(['node', 'elanous', 'harness', 'ask', concurrentGoalPath, '--substrate', 'fleet', '--json']);
        };
        await Promise.all([runConcurrent(), runConcurrent()]);
        assert.equal(submitCalls, 1, 'two concurrent launches of the same request must end in one goal');
        assert.equal(door.rows(concurrentReqId).filter((r) => r.event === 'consumed').length, 1);
        assert.equal(door.rows(concurrentReqId).filter((r) => r.event === 'refused-duplicate').length, 1);
        ctx.recorder.event('fleet-ask-concurrent-converged', { submitCalls });

        // 1c. Local substrate and inherited receipt keep their existing consume-at-gate behavior.
        const localGoalPath = join(root, 'GOAL-local.md');
        const localBody = makeGoal('Local ask');
        writeFileSync(localGoalPath, localBody);
        const localReqId = launchRequestId(localBody);
        const runLocal = async () => {
          process.exitCode = 0;
          const p = new Command().exitOverride();
          installHarnessCliCommand(p, {
            registerSink: async () => {},
            resolveSurface: async () => 'harness',
            ask: async () => { throw new Error('local-fail'); },
            launchGate: {
              readBudget: async () => ({ action: 'proceed', reasons: ['within budget'] }),
              activeRuns: () => [],
              launchDoor: door,
            },
          });
          await p.parseAsync(['node', 'elanous', 'harness', 'ask', localGoalPath, '--substrate', 'local']);
          return process.exitCode ?? 0;
        };
        const rcLocal = await runLocal();
        assert.equal(rcLocal, 1, 'local ask failure must exit non-zero');
        assert.equal(door.rows(localReqId).some((r) => r.event === 'consumed'), true, 'local substrate consumes at gate even if launch fails');
        assert.equal(door.rows(localReqId).some((r) => r.event === 'launch-failed'), true, 'local launch failure is recorded');

        // Inherited receipt on fleet branch uses the inherited receipt without double-consuming.
        const inheritedGoalPath = join(root, 'GOAL-inherited.md');
        const inheritedBody = makeGoal('Inherited ask');
        writeFileSync(inheritedGoalPath, inheritedBody);
        const inheritedId = door.requestId(inheritedBody, { reason: 'parent' });
        const parentConsume = door.consume(inheritedId);
        assert.equal(parentConsume.status, 'consumed');
        process.env[LAUNCH_DOOR_RECEIPT_ENV] = inheritedId;
        submitBehavior = 'accept';
        submitCalls = 0;
        const rcInherited = await (async () => {
          process.exitCode = 0;
          const p = new Command().exitOverride();
          installHarnessCliCommand(p, {
            registerSink: async () => {},
            resolveSurface: async () => 'harness',
            ask: async () => {},
            launchGate: {
              readBudget: async () => ({ action: 'proceed', reasons: ['within budget'] }),
              activeRuns: () => [],
              launchDoor: door,
            },
          });
          await p.parseAsync(['node', 'elanous', 'harness', 'ask', inheritedGoalPath, '--substrate', 'fleet', '--json']);
          return process.exitCode ?? 0;
        })();
        assert.equal(rcInherited, 0);
        assert.equal(submitCalls, 1);
        assert.equal(door.rows(inheritedId).filter((r) => r.event === 'consumed').length, 1);
      } finally {
        delete process.env[LAUNCH_DOOR_RECEIPT_ENV];
        planSpy.mockRestore();
        submitSpy.mockRestore();
        resetElanousConfigDir();
        process.exitCode = previousExitCode ?? 0;
        if (previousDoorMode === undefined) delete process.env.ELANOUS_LAUNCH_DOOR_MODE;
        else process.env.ELANOUS_LAUNCH_DOOR_MODE = previousDoorMode;
      }

      // --- Part 2: `conductorOverflowFleet` queues plain goals when conductor.lock is held ---
      const fleet = conductorOverflowFleet({
        dir: conductorDir,
        staleMin: 30,
        policy: {} as WorkerFleetPolicy,
        world: 'ops',
        version: 'elan',
        now: () => new Date(t0),
        runId: 'elan-overflow-sim',
        repair: {
          kind: 'land-repair',
          prefix: 'LAND-REPAIR-',
          progressMin: 30,
          done: (pr, cls) => `Repair PR #${pr} (${cls})`,
          contract: (id, pr, cls) => repairCellContract(id, pr, cls),
        },
      });

      holdLock(t0);
      const plainReq = {
        target: 'child-harness' as const,
        owner: 'elan-1',
        goal: 'fix-export\nWrite non-empty output',
        params: { elan: 'elan-1' },
      };
      const expectedId = elanGoalId('elan-1', 'fix-export');
      const expectedWid = `conductor:${expectedId}`;

      // 2a. Plain goal while lock is held -> queued with the same worker id.
      const q1 = await fleet.spawn(plainReq);
      assert.deepEqual(q1.ok ? { ok: true, workerId: q1.workerId, driver: q1.driver } : q1, {
        ok: true,
        workerId: expectedWid,
        driver: 'conductor',
      });
      assert.equal(waitingGoals(conductorDir).has(expectedId), true, 'plain goal must wait in goal-queue');
      assert.equal(goalQueueFiles(conductorDir), 1);

      // 2b. `collect` while waiting in goal-queue answers working (running), not missing.
      const c1 = await fleet.collect(expectedWid);
      assert.deepEqual('refused' in c1 ? c1 : { state: c1.state, final: c1.final }, { state: 'working', final: false });

      // 2c. A second spawn while waiting in goal-queue does not write a second file.
      const q2 = await fleet.spawn(plainReq);
      assert.equal(q2.ok, true);
      if (q2.ok) assert.equal(q2.workerId, expectedWid);
      assert.equal(goalQueueFiles(conductorDir), 1, 'waiting goal must not be written twice');

      // 2d. `stop` takes it out of the queue even while the lock is still held.
      const stopped = await fleet.stop(expectedWid, 'no longer needed');
      assert.equal(stopped.ok, true);
      assert.equal(waitingGoals(conductorDir).has(expectedId), false);
      assert.equal(goalQueueFiles(conductorDir), 0);

      // 2e. Re-queue, then conductor harvests -> moves to ledger.json; spawning again while lock held writes nothing twice.
      const q3 = await fleet.spawn(plainReq);
      assert.equal(q3.ok, true);
      assert.equal(goalQueueFiles(conductorDir), 1);
      nodeHarvest({
        dir: conductorDir,
        now: new Date(t0 + 60_000),
        runId: 'conductor-live',
        policy: loadFleetConductorPolicy(),
        ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts,
      });
      rmSync(lockPath, { force: true });
      assert.equal(goalQueueFiles(conductorDir), 0);
      assert.equal(readLedger({ dir: conductorDir }).goals[expectedId]?.status, 'verified');

      holdLock(t0 + 120_000);
      const q4 = await fleet.spawn(plainReq);
      assert.equal(q4.ok, true);
      assert.equal(goalQueueFiles(conductorDir), 0, 'goal already in ledger.json must not be queued again');

      // 2e2. A goal whose row has ended is not answered «queued» while nothing was written: it stays `busy` until the ledger is free.
      const ledgerPath = join(conductorDir, 'ledger.json'), ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      ledger.goals[expectedId].status = 'failed';
      writeFileSync(ledgerPath, JSON.stringify(ledger));
      const q5 = await fleet.spawn(plainReq);
      assert.equal(q5.ok, false);
      if (!q5.ok) assert.match(q5.refused, /^busy: /u);
      assert.equal(goalQueueFiles(conductorDir), 0);

      // 2f. Repairs of a pull request keep the answer `busy` when the lock is held.
      const repairRes = await fleet.spawn({
        target: 'child-harness',
        owner: 'land-repair',
        goal: 'PR #999 @ aaaaaaaaaaaa — refused review-must-fix: review fail\nrepo: /r',
        params: { elan: 'land-repair' },
      });
      assert.equal(repairRes.ok, false);
      if (!repairRes.ok) assert.match(repairRes.refused, /^busy: /u);

      ctx.recorder.event('conductor-overflow-queue-verified', { expectedWid, queuedAfterHarvest: goalQueueFiles(conductorDir) });
      return { ok: true };
    },
  },
];
