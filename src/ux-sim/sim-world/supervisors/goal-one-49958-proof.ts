// GOAL-ONE-49958-PROOF — Cleanup closure retires linked recovery goals under one lock and reapRecoveryGoals preserves active goals
import { strict as assert } from 'node:assert';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { fleetGoals, orphanRecoveryGoals } from '../../../kit/failure-inbox/recovery-goals.js';
import { ledgerPath, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);

function addFailureWithGoal(root: string, label: string, report: Parameters<typeof recordFailure>[1], now: number, goalOver: Partial<GoalRow> = {}) {
  const id = recordFailure(label, report, root, now);
  const dir = dirOf(root);
  const ledger = readLedger({ dir });
  const goal: GoalRow = {
    id: 'FU-RECOVERY-' + id,
    version: 'fixture',
    kind: 'implement',
    world: 'ops',
    priority: 'P0',
    title: label,
    done: 'Repair failure',
    route: 'goal',
    why: 'failure-inbox ' + id,
    status: 'verified',
    attempts: 0,
    triedHosts: [],
    at: new Date(now).toISOString(),
    ...goalOver,
  };
  ledger.goals[goal.id] = goal;
  writeJsonAtomic(ledgerPath({ dir }), ledger);
  return { id, goalId: goal.id };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-49958-PROOF',
    title: 'Cleanup closure retires linked recovery goals under one lock and reapRecoveryGoals preserves active goals',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.parse('2026-12-23T14:00:00Z');
      const closedPr = (n: number) => ({ number: n, state: 'CLOSED', mergedAt: null, body: '' });

      // 1. Finding 1: pr-closed cleanup with a linked recovery goal completes in a single conductor lock.
      const { id: cleanupId, goalId: cleanupGoalId } = addFailureWithGoal(
        root,
        'PR #42 check failed',
        { kind: 'pr', ref: '#42', head: 'a'.repeat(40) },
        now,
        { pr: 42 },
      );
      await closeFailure(cleanupId, 'pr-closed #42', root, now + 1, { pr: closedPr });
      assert.equal(failures(root).find(r => r.id === cleanupId)?.status, 'closed');
      assert.equal(failures(root).find(r => r.id === cleanupId)?.proof, 'pr-closed #42');
      const retiredGoal = fleetGoals(root).find(g => g.id === cleanupGoalId);
      assert.equal(retiredGoal?.status, 'done');
      assert.equal(retiredGoal?.summary, 'pr-closed #42');
      ctx.recorder.event('cleanup-single-lock', { id: cleanupId, goalId: cleanupGoalId });

      // 1b. Retry / resume after a crash between inbox save and ledger write.
      const { id: resumeId, goalId: resumeGoalId } = addFailureWithGoal(
        root,
        'PR #43 check failed',
        { kind: 'pr', ref: '#43', head: 'b'.repeat(40) },
        now + 2,
        { pr: 43 },
      );
      const resumeRow = failures(root).find(r => r.id === resumeId)!;
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...resumeRow, status: 'closed', closed: now + 3, proof: 'pr-closed #43' }) + '\n');
      await closeFailure(resumeId, 'pr-closed #43', root, now + 4, { pr: closedPr });
      assert.equal(fleetGoals(root).find(g => g.id === resumeGoalId)?.status, 'done');
      await assert.rejects(closeFailure(resumeId, 'pr-closed #43', root, now + 5, { pr: closedPr }), /Failure already closed/);
      ctx.recorder.event('cleanup-resume', { id: resumeId, goalId: resumeGoalId });

      // 2. Finding 2: reapRecoveryGoals (via sweepFailures) preserves placed, host-bound, and PR-linked active goals.
      const sweepRoot = join(root, 'sweep');
      const closeRow = (id: string, proof: string, ts: number) => {
        const row = failures(sweepRoot).find(r => r.id === id)!;
        appendFileSync(join(sweepRoot, 'failure-inbox.jsonl'), JSON.stringify({ ...row, status: 'closed', closed: ts, proof }) + '\n');
      };
      const placed = addFailureWithGoal(sweepRoot, 'Placed work', { kind: 'other' }, now + 10, { status: 'placed' });
      const hosted = addFailureWithGoal(sweepRoot, 'Hosted work', { kind: 'other' }, now + 11, { status: 'verified', host: 'sim-host-1' });
      const withPr = addFailureWithGoal(sweepRoot, 'PR work', { kind: 'other' }, now + 12, { status: 'verified', pr: 77 });
      const idle = addFailureWithGoal(sweepRoot, 'Idle orphan', { kind: 'other' }, now + 13, { status: 'verified' });
      closeRow(placed.id, 'test green done', now + 14);
      closeRow(hosted.id, 'test green done', now + 15);
      closeRow(withPr.id, 'test green done', now + 16);
      closeRow(idle.id, 'test green done', now + 17);

      assert.deepEqual(orphanRecoveryGoals(sweepRoot, failures(sweepRoot)).map(o => o.goal.id), [idle.goalId]);
      await sweepFailures(sweepRoot, now + 18);

      const byId = new Map(fleetGoals(sweepRoot).map(g => [g.id, g]));
      assert.equal(byId.get(placed.goalId)?.status, 'placed');
      assert.equal(byId.get(hosted.goalId)?.status, 'verified');
      assert.equal(byId.get(hosted.goalId)?.host, 'sim-host-1');
      assert.equal(byId.get(withPr.goalId)?.status, 'verified');
      assert.equal(byId.get(withPr.goalId)?.pr, 77);
      assert.equal(byId.get(idle.goalId)?.status, 'done');
      assert.equal(byId.get(idle.goalId)?.summary, 'test green done');
      ctx.recorder.event('reap-preserves-active', { reaped: [idle.goalId], preserved: [placed.goalId, hosted.goalId, withPr.goalId] });

      // 2b. closeCleanup still refuses to close when its linked recovery goal is active.
      const { id: activeId, goalId: activeGoalId } = addFailureWithGoal(
        sweepRoot,
        'PR #88 active',
        { kind: 'pr', ref: '#88', head: 'c'.repeat(40) },
        now + 20,
        { status: 'placed', pr: 88 },
      );
      await assert.rejects(
        closeFailure(activeId, 'pr-closed #88', sweepRoot, now + 21, { pr: closedPr }),
        /Recovery goal still active or owned elsewhere/,
      );
      assert.equal(failures(sweepRoot).find(r => r.id === activeId)?.closed, undefined);
      assert.equal(fleetGoals(sweepRoot).find(g => g.id === activeGoalId)?.status, 'placed');
      ctx.recorder.event('cleanup-refuses-active', { id: activeId, goalId: activeGoalId });

      return { ok: true };
    },
  },
];
