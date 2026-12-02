// ELN-AUTO-SUBAGENT-LARGE-TASK (0.4.12):
// Automatic decomposition & isolated subagent dispatch for large tasks:
// - Evaluates split thresholds (file count, estimated duration, independent subtask count).
// - Keeps parent session focused on flow & adjudication while subagents execute in isolated worktrees.
// - Enforces concurrency cap, per-subtask retry limit, internal queue, result collection, and token budget coupling.

import { createHash } from 'node:crypto';
import { join } from 'node:path';

export interface SubtaskSpec {
  readonly id: string;
  readonly title: string;
  readonly files: readonly string[];
  readonly estimatedMinutes: number;
  readonly estimatedTokens: number;
}

export interface LargeTaskInput {
  readonly taskId: string;
  readonly title: string;
  readonly subtasks: readonly SubtaskSpec[];
}

export interface AutoSubagentPolicy {
  readonly minFilesForSplit: number;
  readonly minEstimatedMinutes: number;
  readonly minIndependentSubtasks: number;
  readonly concurrencyLimit: number;
  readonly retryLimit: number;
  readonly tokenBudgetTotal: number;
  readonly worktreeBaseDir: string;
}

export interface SplitAssessment {
  readonly shouldSplit: boolean;
  readonly reasons: readonly string[];
  readonly totalFiles: number;
  readonly totalEstimatedMinutes: number;
  readonly independentCount: number;
}

export interface IsolatedSubagentWorktree {
  readonly subtaskId: string;
  readonly worktreePath: string;
  readonly branchName: string;
}

export interface SubagentRunAttemptResult {
  readonly ok: boolean;
  readonly tokensUsed: number;
  readonly summary: string;
  readonly error?: string;
}

export interface CollectedSubtaskOutcome {
  readonly subtaskId: string;
  readonly status: 'succeeded' | 'failed' | 'budget_skipped';
  readonly attempts: number;
  readonly tokensUsed: number;
  readonly worktree: IsolatedSubagentWorktree | null;
  readonly summary: string;
  readonly lastError?: string;
}

export interface AutoSubagentBatchReport {
  readonly schemaVersion: 'auto-subagent-batch@1';
  readonly taskId: string;
  readonly parentRole: 'flow-and-adjudication-only';
  readonly verdict: 'all_succeeded' | 'partial_failure' | 'budget_stopped';
  readonly peakConcurrency: number;
  readonly totalTokensUsed: number;
  readonly remainingTokenBudget: number;
  readonly outcomes: readonly CollectedSubtaskOutcome[];
  readonly digestSha256: string;
}

export function assessLargeTaskSplit(task: LargeTaskInput, policy: AutoSubagentPolicy): SplitAssessment {
  const uniqueFiles = new Set<string>();
  let totalEstimatedMinutes = 0;
  for (const sub of task.subtasks) {
    for (const f of sub.files) uniqueFiles.add(f);
    totalEstimatedMinutes += sub.estimatedMinutes;
  }

  // Independent subtasks have disjoint file sets
  const seenFiles = new Set<string>();
  let independentCount = 0;
  for (const sub of task.subtasks) {
    const overlaps = sub.files.some((f) => seenFiles.has(f));
    if (!overlaps) {
      independentCount++;
      for (const f of sub.files) seenFiles.add(f);
    }
  }

  const reasons: string[] = [];
  if (uniqueFiles.size >= policy.minFilesForSplit) {
    reasons.push(`file-count:${uniqueFiles.size}>=${policy.minFilesForSplit}`);
  }
  if (totalEstimatedMinutes >= policy.minEstimatedMinutes) {
    reasons.push(`estimated-minutes:${totalEstimatedMinutes}>=${policy.minEstimatedMinutes}`);
  }
  if (independentCount >= policy.minIndependentSubtasks) {
    reasons.push(`independent-subtasks:${independentCount}>=${policy.minIndependentSubtasks}`);
  }

  return {
    shouldSplit: reasons.length > 0 && task.subtasks.length >= 2,
    reasons,
    totalFiles: uniqueFiles.size,
    totalEstimatedMinutes,
    independentCount,
  };
}

export function allocateIsolatedWorktree(
  worktreeBaseDir: string,
  taskId: string,
  subtaskId: string,
): IsolatedSubagentWorktree {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, '-');
  const safeSub = subtaskId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return {
    subtaskId,
    worktreePath: join(worktreeBaseDir, `${safeTask}-${safeSub}`),
    branchName: `subagent/${safeTask}/${safeSub}`,
  };
}

export async function runAutoSubagentBatch(opts: {
  readonly task: LargeTaskInput;
  readonly policy: AutoSubagentPolicy;
  readonly executeSubtask: (input: {
    readonly subtask: SubtaskSpec;
    readonly attempt: number;
    readonly worktree: IsolatedSubagentWorktree;
  }) => Promise<SubagentRunAttemptResult> | SubagentRunAttemptResult;
}): Promise<AutoSubagentBatchReport> {
  if (!Number.isInteger(opts.policy.concurrencyLimit) || opts.policy.concurrencyLimit < 1) {
    throw new Error('concurrencyLimit must be a positive integer');
  }
  if (!Number.isInteger(opts.policy.retryLimit) || opts.policy.retryLimit < 0) {
    throw new Error('retryLimit must be a non-negative integer');
  }

  const queue = [...opts.task.subtasks];
  const outcomeById = new Map<string, CollectedSubtaskOutcome>();
  let activeCount = 0;
  let peakConcurrency = 0;
  let totalTokensUsed = 0;
  let reservedTokens = 0;

  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const subtask = queue.shift();
      if (!subtask) return;

      // Token budget gate before launching isolated subagent
      if (totalTokensUsed + reservedTokens + subtask.estimatedTokens > opts.policy.tokenBudgetTotal) {
        outcomeById.set(subtask.id, {
          subtaskId: subtask.id,
          status: 'budget_skipped',
          attempts: 0,
          tokensUsed: 0,
          worktree: null,
          summary: 'skipped: token budget insufficient',
        });
        continue;
      }

      reservedTokens += subtask.estimatedTokens;
      activeCount++;
      if (activeCount > peakConcurrency) peakConcurrency = activeCount;

      const worktree = allocateIsolatedWorktree(opts.policy.worktreeBaseDir, opts.task.taskId, subtask.id);
      let attempts = 0;
      let subtaskTokens = 0;
      let succeeded = false;
      let lastSummary = '';
      let lastError: string | undefined;

      try {
        while (attempts <= opts.policy.retryLimit) {
          attempts++;
          const res = await opts.executeSubtask({ subtask, attempt: attempts, worktree });
          subtaskTokens += Math.max(0, res.tokensUsed);
          lastSummary = res.summary;
          if (res.ok) {
            succeeded = true;
            lastError = undefined;
            break;
          }
          lastError = res.error ?? 'subagent attempt failed';
          // Check remaining budget before retrying
          if (totalTokensUsed + subtaskTokens + subtask.estimatedTokens > opts.policy.tokenBudgetTotal) {
            break;
          }
        }
      } finally {
        reservedTokens -= subtask.estimatedTokens;
        totalTokensUsed += subtaskTokens;
        activeCount--;
      }

      outcomeById.set(subtask.id, {
        subtaskId: subtask.id,
        status: succeeded ? 'succeeded' : 'failed',
        attempts,
        tokensUsed: subtaskTokens,
        worktree,
        summary: lastSummary,
        ...(lastError ? { lastError } : {}),
      });
    }
  };

  const workerCount = Math.min(opts.policy.concurrencyLimit, opts.task.subtasks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const outcomes = opts.task.subtasks.map((s) => outcomeById.get(s.id)!);
  const anySkipped = outcomes.some((o) => o.status === 'budget_skipped');
  const anyFailed = outcomes.some((o) => o.status === 'failed');
  const verdict: AutoSubagentBatchReport['verdict'] = anySkipped
    ? 'budget_stopped'
    : anyFailed
      ? 'partial_failure'
      : 'all_succeeded';

  const payload = {
    schemaVersion: 'auto-subagent-batch@1' as const,
    taskId: opts.task.taskId,
    parentRole: 'flow-and-adjudication-only' as const,
    verdict,
    peakConcurrency,
    totalTokensUsed,
    remainingTokenBudget: Math.max(0, opts.policy.tokenBudgetTotal - totalTokensUsed),
    outcomes,
  };
  const digestSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { ...payload, digestSha256 };
}
