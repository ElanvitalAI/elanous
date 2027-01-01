import { strict as assert } from 'node:assert';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { fleetGoals, orphanRecoveryGoals } from '../../../kit/failure-inbox/recovery-goals.js';
import { ledgerPath, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';

const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
function proofFor(root: string, graphId: string) {
  const receipt = join(root, 'quiet-case-receipt.json');
  const started = Date.now();
  writeJsonAtomic(receipt, {
    graphId,
    runId: 'quiet-case-run',
    status: 'done',
    dryRun: false,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(started).toISOString(),
  });
  return `test green ${receipt}`;
}

function addGoal(root: string, failureId: string, extra: Partial<GoalRow> = {}): GoalRow {
  const goal: GoalRow = {
    id: 'FU-RECOVERY-' + failureId,
    version: 'quiet-case',
    kind: 'implement',
    world: 'ops',
    priority: 'P1',
    title: 'Quiet repair',
    done: 'Repair the reported case',
    route: 'goal',
    why: 'failure-inbox ' + failureId,
    status: 'verified',
    attempts: 0,
    triedHosts: [],
    at: new Date().toISOString(),
    ...extra,
  };
  const ledger = readLedger({ dir: dirOf(root) });
  ledger.goals[goal.id] = goal;
  writeJsonAtomic(ledgerPath({ dir: dirOf(root) }), ledger);
  return goal;
}

function report(root: string, label: string, at = Date.now()) {
  return recordFailure(label, { kind: 'loop', ref: label, evidence: 'quiet-case report' }, root, at);
}

export async function verifyQuietCaseEndsItsRepair(root: string) {
  const quietRoot = join(root, 'quiet-closure');
  const quietId = report(quietRoot, 'quiet case');
  const quietGoal = addGoal(quietRoot, quietId);
  const quietProof = proofFor(quietRoot, 'quiet case');
  await closeFailure(quietId, quietProof, quietRoot);
  assert.deepEqual(
    [failures(quietRoot)[0]?.status, fleetGoals(quietRoot)[0]?.status, orphanRecoveryGoals(quietRoot, failures(quietRoot))],
    ['closed', 'done', []],
  );

  const protectedRoot = join(root, 'protected');
  const protectedId = report(protectedRoot, 'protected case');
  const protectedGoal = addGoal(protectedRoot, protectedId, { host: 'worker-a' });
  const protectedProof = proofFor(protectedRoot, 'protected case');
  await closeFailure(protectedId, protectedProof, protectedRoot);
  assert.deepEqual(
    [fleetGoals(protectedRoot)[0]?.status, orphanRecoveryGoals(protectedRoot, failures(protectedRoot))],
    ['verified', []],
  );

  const silentRoot = join(root, 'silent');
  const silentId = report(silentRoot, 'silent case');
  const silentGoal = addGoal(silentRoot, silentId);
  assert.deepEqual(
    [failures(silentRoot)[0]?.closed, orphanRecoveryGoals(silentRoot, failures(silentRoot))],
    [undefined, []],
  );

  const recurrenceRoot = join(root, 'recurrence');
  const recurrenceId = report(recurrenceRoot, 'recurring report', 10);
  report(recurrenceRoot, 'recurring report', 20);
  const recurrenceGoal = addGoal(recurrenceRoot, recurrenceId);
  const recurrenceProof = proofFor(recurrenceRoot, 'recurring report');
  await closeFailure(recurrenceId, recurrenceProof, recurrenceRoot);
  await sweepFailures(recurrenceRoot);
  const recurrenceRows = failures(recurrenceRoot);
  assert.deepEqual(
    [recurrenceRows.length, recurrenceRows[0]?.count, fleetGoals(recurrenceRoot).map(g => [g.id, g.status, g.summary]), orphanRecoveryGoals(recurrenceRoot, recurrenceRows)],
    [1, 2, [[recurrenceGoal.id, 'done', recurrenceProof]], []],
  );
  await sweepFailures(recurrenceRoot);
  assert.deepEqual(fleetGoals(recurrenceRoot).map(g => [g.id, g.status, g.summary]), [[recurrenceGoal.id, 'done', recurrenceProof]]);

  const raceRoot = join(root, 'report-races-closure');
  const raceId = report(raceRoot, 'report racing with closure');
  const raceGoal = addGoal(raceRoot, raceId);
  const raceProof = proofFor(raceRoot, 'report racing with closure');
  const lock = join(dirOf(raceRoot), 'conductor.lock');
  writeJsonAtomic(lock, { run: 'report-arrived-during-close', at: new Date().toISOString() });
  const pending = await closeFailure(raceId, raceProof, raceRoot);
  assert.deepEqual(
    [pending.closed, pending.pendingProof, failures(raceRoot)[0]?.status, fleetGoals(raceRoot)[0]?.status, orphanRecoveryGoals(raceRoot, failures(raceRoot))],
    [undefined, raceProof, 'new', 'verified', []],
  );
  rmSync(lock);
  await sweepFailures(raceRoot);
  assert.deepEqual(
    [failures(raceRoot)[0]?.status, fleetGoals(raceRoot)[0]?.status, fleetGoals(raceRoot)[0]?.summary, orphanRecoveryGoals(raceRoot, failures(raceRoot))],
    ['closed', 'done', raceProof, []],
  );

  return {
    quiet: [quietGoal.id, 'closed', 'done'],
    protected: [protectedGoal.id, 'verified', 0],
    silent: [silentGoal.id, 'open', 0],
    recurrence: [recurrenceGoal.id, 2, 'done'],
    race: [raceGoal.id, 'open-while-locked', 'done-after-sweep'],
  } as const;
}

export const simWorldScenarios = [
  {
    id: 'QUIET-CASE-ENDS-ITS-REPAIR',
    title: 'Quiet closure retires repaired goals without hiding protected, silent, recurring, or racing reports',
    async run({ universeRoot }: { universeRoot: string }) {
      await verifyQuietCaseEndsItsRepair(universeRoot);
      return { ok: true } as const;
    },
  },
] as const;
