// ELN-AUTO-SUBAGENT-LARGE-TASK (0.4.12):
// Verifies automatic large-task split assessment, isolated worktree allocation,
// concurrency cap enforcement, retry limit handling, and token budget coupling.

import { describe, expect, test } from 'bun:test';
import {
  assessLargeTaskSplit,
  runAutoSubagentBatch,
  type AutoSubagentPolicy,
  type LargeTaskInput,
} from './auto-subagent-planner.js';

function makePolicy(overrides: Partial<AutoSubagentPolicy> = {}): AutoSubagentPolicy {
  return {
    minFilesForSplit: 4, // Source: 내부 문서 `CONDUCTOR` §5 (test split threshold)
    minEstimatedMinutes: 20, // Source: 내부 문서 `CONDUCTOR` §5 (test duration threshold)
    minIndependentSubtasks: 2, // Source: 내부 문서 `CONDUCTOR` §5 (test fan-out threshold)
    concurrencyLimit: 2, // Source: 내부 문서 `CONDUCTOR` §5 (test concurrency bound)
    retryLimit: 1, // Source: 내부 문서 `CONDUCTOR` §5 (test retry bound)
    tokenBudgetTotal: 10_000, // Source: 내부 문서 `CONDUCTOR` §5 (test token budget)
    worktreeBaseDir: '/tmp/subagent-worktrees',
    ...overrides,
  };
}

describe('ELN-AUTO-SUBAGENT-LARGE-TASK (0.4.12): large-task split, isolated worktrees, concurrency & token budget', () => {
  test('triggers split on large independent tasks and keeps small single-unit tasks inline', () => {
    const policy = makePolicy();

    const smallTask: LargeTaskInput = {
      taskId: 'small-1',
      title: 'Fix typo',
      subtasks: [{ id: 's1', title: 'Edit README', files: ['README.md'], estimatedMinutes: 3, estimatedTokens: 500 }],
    };
    expect(assessLargeTaskSplit(smallTask, policy).shouldSplit).toBe(false);

    const largeTask: LargeTaskInput = {
      taskId: 'large-1',
      title: 'Implement 3 independent modules',
      subtasks: [
        { id: 'mod-a', title: 'Module A', files: ['src/a.ts', 'src/a.test.ts'], estimatedMinutes: 10, estimatedTokens: 2000 },
        { id: 'mod-b', title: 'Module B', files: ['src/b.ts', 'src/b.test.ts'], estimatedMinutes: 10, estimatedTokens: 2000 },
        { id: 'mod-c', title: 'Module C', files: ['src/c.ts', 'src/c.test.ts'], estimatedMinutes: 10, estimatedTokens: 2000 },
      ],
    };
    const assessed = assessLargeTaskSplit(largeTask, policy);
    expect(assessed.shouldSplit).toBe(true);
    expect(assessed.totalFiles).toBe(6);
    expect(assessed.independentCount).toBe(3);
  });

  test('executes subagents in isolated worktrees respecting concurrency cap, retry limit, and result collection', async () => {
    const task: LargeTaskInput = {
      taskId: 'batch-42',
      title: 'Multi-module feature',
      subtasks: [
        { id: 'a', title: 'A', files: ['a.ts'], estimatedMinutes: 5, estimatedTokens: 1500 },
        { id: 'b', title: 'B', files: ['b.ts'], estimatedMinutes: 5, estimatedTokens: 1500 },
        { id: 'c', title: 'C', files: ['c.ts'], estimatedMinutes: 5, estimatedTokens: 1500 },
      ],
    };

    const seenWorktrees = new Set<string>();
    const report = await runAutoSubagentBatch({
      task,
      policy: makePolicy({
        concurrencyLimit: 2, // Source: 내부 문서 `CONDUCTOR` §5 (test concurrency bound)
        retryLimit: 1, // Source: 내부 문서 `CONDUCTOR` §5 (test retry bound)
        tokenBudgetTotal: 10_000, // Source: 내부 문서 `CONDUCTOR` §5 (test token budget)
      }),
      executeSubtask: async ({ subtask, attempt, worktree }) => {
        seenWorktrees.add(worktree.worktreePath);
        await new Promise((r) => setTimeout(r, 5));
        // Subtask b fails once then succeeds on retry #2
        if (subtask.id === 'b' && attempt === 1) {
          return { ok: false, tokensUsed: 600, summary: 'transient fail', error: 'flaky' };
        }
        return { ok: true, tokensUsed: 1200, summary: `${subtask.id} done on attempt ${attempt}` };
      },
    });

    expect(report.parentRole).toBe('flow-and-adjudication-only');
    expect(report.verdict).toBe('all_succeeded');
    expect(report.peakConcurrency).toBe(2);
    expect(seenWorktrees.size).toBe(3);
    expect(report.outcomes.find((o) => o.subtaskId === 'b')?.attempts).toBe(2);
    expect(report.totalTokensUsed).toBe(4200);
    expect(report.remainingTokenBudget).toBe(5800);
  });

  test('enforces token budget cap by skipping subtasks that exceed remaining budget', async () => {
    const task: LargeTaskInput = {
      taskId: 'budget-99',
      title: 'Tight budget batch',
      subtasks: [
        { id: 't1', title: 'T1', files: ['1.ts'], estimatedMinutes: 5, estimatedTokens: 2000 },
        { id: 't2', title: 'T2', files: ['2.ts'], estimatedMinutes: 5, estimatedTokens: 2000 },
        { id: 't3', title: 'T3', files: ['3.ts'], estimatedMinutes: 5, estimatedTokens: 2000 },
      ],
    };

    const report = await runAutoSubagentBatch({
      task,
      policy: makePolicy({
        concurrencyLimit: 1, // Source: 내부 문서 `CONDUCTOR` §5 (test serial execution)
        tokenBudgetTotal: 4500, // Source: 내부 문서 `CONDUCTOR` §5 (test tight budget)
      }),
      executeSubtask: ({ subtask }) => ({ ok: true, tokensUsed: 2000, summary: `${subtask.id} ok` }),
    });

    expect(report.verdict).toBe('budget_stopped');
    expect(report.outcomes.map((o) => o.status)).toEqual(['succeeded', 'succeeded', 'budget_skipped']);
    expect(report.totalTokensUsed).toBe(4000);
    expect(report.remainingTokenBudget).toBe(500);
  });
});
