/**
 * RUNNER-LINE-RATCHET: prevents line-count growth in `src/graph-runner/runner.ts`
 * and emits a pregate warning while line count remains above the target goal (<= 2,000).
 *
 * Usage:
 *   bun scripts/runner-line-ratchet.ts           # check against baseline (exit 1 on growth)
 *   bun scripts/runner-line-ratchet.ts --json    # emit structured JSON verdict
 *   bun scripts/runner-line-ratchet.ts --update  # tighten baseline when runner.ts shrinks
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const RUNNER_LINE_BASELINE_REL = 'scripts/runner-line-ratchet.baseline.json';

export interface RunnerLineBaseline {
  readonly schema: 1;
  readonly targetPath: string;
  readonly baselineLines: number;
  readonly goalLines: number;
}

export interface RunnerLineRatchetVerdict {
  readonly ok: boolean;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly targetPath: string;
  readonly currentLines: number;
  readonly baselineLines: number;
  readonly goalLines: number;
  readonly deltaFromBaseline: number;
  readonly remainingToGoal: number;
  readonly canTightenBaseline: boolean;
  readonly warning: string | null;
  readonly message: string;
}

export function countSourceLines(source: string): number {
  if (source.length === 0) return 0;
  const normalized = source.endsWith('\n') ? source.slice(0, -1) : source;
  if (normalized.length === 0) return 0;
  return normalized.split('\n').length;
}

export function loadRunnerLineBaseline(repoRoot: string): RunnerLineBaseline {
  const baselineFile = resolve(repoRoot, RUNNER_LINE_BASELINE_REL);
  const parsed = JSON.parse(readFileSync(baselineFile, 'utf8')) as Partial<RunnerLineBaseline>;
  if (
    parsed.schema !== 1 ||
    typeof parsed.targetPath !== 'string' ||
    !parsed.targetPath.trim() ||
    typeof parsed.baselineLines !== 'number' ||
    !Number.isInteger(parsed.baselineLines) ||
    parsed.baselineLines <= 0 ||
    typeof parsed.goalLines !== 'number' ||
    !Number.isInteger(parsed.goalLines) ||
    parsed.goalLines <= 0
  ) {
    throw new Error(`Invalid runner-line-ratchet baseline at ${baselineFile}`);
  }
  return {
    schema: 1,
    targetPath: parsed.targetPath,
    baselineLines: parsed.baselineLines,
    goalLines: parsed.goalLines,
  };
}

export function evaluateRunnerLineRatchet(input: {
  targetPath: string;
  currentLines: number;
  baselineLines: number;
  goalLines: number;
}): RunnerLineRatchetVerdict {
  const { targetPath, currentLines, baselineLines, goalLines } = input;
  const deltaFromBaseline = currentLines - baselineLines;
  const remainingToGoal = Math.max(0, currentLines - goalLines);
  const canTightenBaseline = currentLines < baselineLines;

  if (currentLines > baselineLines) {
    const message =
      `RUNNER_LINE_RATCHET_RED ${targetPath}: ${currentLines} lines exceeds baseline ${baselineLines} (+${deltaFromBaseline}; goal <= ${goalLines})`;
    return {
      ok: false,
      status: 'fail',
      targetPath,
      currentLines,
      baselineLines,
      goalLines,
      deltaFromBaseline,
      remainingToGoal,
      canTightenBaseline: false,
      warning: message,
      message,
    };
  }

  if (currentLines > goalLines) {
    const tightenHint = canTightenBaseline
      ? ` (shrunk by ${baselineLines - currentLines}; update baseline to ${currentLines})`
      : '';
    const warning =
      `PREGATE_WARNING runner-line-ratchet ${targetPath}: ${currentLines} lines > goal ${goalLines} (${remainingToGoal} over goal; baseline ${baselineLines})${tightenHint}`;
    return {
      ok: true,
      status: 'warn',
      targetPath,
      currentLines,
      baselineLines,
      goalLines,
      deltaFromBaseline,
      remainingToGoal,
      canTightenBaseline,
      warning,
      message: warning,
    };
  }

  const message = `RUNNER_LINE_RATCHET_OK ${targetPath}: ${currentLines} lines <= goal ${goalLines}`;
  return {
    ok: true,
    status: 'ok',
    targetPath,
    currentLines,
    baselineLines,
    goalLines,
    deltaFromBaseline,
    remainingToGoal: 0,
    canTightenBaseline,
    warning: null,
    message,
  };
}

export function checkRunnerLineRatchet(repoRoot: string): RunnerLineRatchetVerdict {
  const baseline = loadRunnerLineBaseline(repoRoot);
  const targetFile = resolve(repoRoot, baseline.targetPath);
  const currentLines = countSourceLines(readFileSync(targetFile, 'utf8'));
  return evaluateRunnerLineRatchet({
    targetPath: baseline.targetPath,
    currentLines,
    baselineLines: baseline.baselineLines,
    goalLines: baseline.goalLines,
  });
}

export function tightenRunnerLineBaseline(repoRoot: string): {
  updated: boolean;
  previousBaseline: number;
  nextBaseline: number;
} {
  const baseline = loadRunnerLineBaseline(repoRoot);
  const currentLines = countSourceLines(readFileSync(resolve(repoRoot, baseline.targetPath), 'utf8'));
  if (currentLines >= baseline.baselineLines) {
    return {
      updated: false,
      previousBaseline: baseline.baselineLines,
      nextBaseline: baseline.baselineLines,
    };
  }
  const updated: RunnerLineBaseline = {
    schema: 1,
    targetPath: baseline.targetPath,
    baselineLines: currentLines,
    goalLines: baseline.goalLines,
  };
  writeFileSync(
    resolve(repoRoot, RUNNER_LINE_BASELINE_REL),
    `${JSON.stringify(updated, null, 2)}\n`,
    'utf8',
  );
  return {
    updated: true,
    previousBaseline: baseline.baselineLines,
    nextBaseline: currentLines,
  };
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  const repoRoot = resolve(import.meta.dir, '..');
  if (args.has('--update')) {
    const res = tightenRunnerLineBaseline(repoRoot);
    if (args.has('--json')) {
      console.log(JSON.stringify(res));
    } else if (res.updated) {
      console.log(`runner-line-ratchet baseline tightened: ${res.previousBaseline} -> ${res.nextBaseline}`);
    } else {
      console.log(`runner-line-ratchet baseline unchanged (${res.previousBaseline})`);
    }
    process.exit(0);
  }
  const verdict = checkRunnerLineRatchet(repoRoot);
  if (args.has('--json')) {
    console.log(JSON.stringify(verdict));
  } else if (verdict.warning) {
    console.warn(verdict.warning);
  } else {
    console.log(verdict.message);
  }
  if (!verdict.ok) process.exit(1);
}
