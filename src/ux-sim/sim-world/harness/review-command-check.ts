// ELAN-ELAN-SCALE-CAPSULE-TASK-52-CAPSULE-REVIEW-LOOP-CAP-10143-SECURITY--1 — The review-loop goal specifies the requested command
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../../..');

export type ReviewGoalCommandCheckResult =
  | { readonly status: 'pass'; readonly ok: true; readonly command: string }
  | { readonly status: 'fail'; readonly ok: false; readonly command: string | null; readonly reason: string }
  | { readonly status: 'unreadable'; readonly ok: false; readonly observable: '확인 불가'; readonly reason: string; readonly error: string };

const ONE_TIME_CMD_PATTERN = /일회성 명령:\s*(.+)$/u;

/** Extracts the requested one-time command from `goal.yaml` and checks exact equality. */
export function verifyReviewGoalCommand(
  goalFilePath: string,
  expectedCommand: string,
): ReviewGoalCommandCheckResult {
  let raw: string;
  try {
    raw = readFileSync(goalFilePath, 'utf8');
  } catch (error) {
    return {
      status: 'unreadable',
      ok: false,
      observable: '확인 불가',
      reason: 'goal.yaml unreadable',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let parsed: unknown;
  try {
    parsed = parse(raw);
  } catch (error) {
    return {
      status: 'unreadable',
      ok: false,
      observable: '확인 불가',
      reason: 'goal.yaml invalid yaml',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const goalValue = parsed && typeof parsed === 'object' && typeof (parsed as { goal?: unknown }).goal === 'string'
    ? (parsed as { goal: string }).goal.trim()
    : null;
  if (!goalValue) {
    return {
      status: 'unreadable',
      ok: false,
      observable: '확인 불가',
      reason: 'goal field missing in goal.yaml',
      error: 'missing string field: goal',
    };
  }

  const extracted = (ONE_TIME_CMD_PATTERN.exec(goalValue)?.[1] ?? goalValue).trim();
  if (extracted === expectedCommand) {
    return { status: 'pass', ok: true, command: extracted };
  }
  return {
    status: 'fail',
    ok: false,
    command: extracted,
    reason: `goal command mismatch: expected '${expectedCommand}', got '${extracted}'`,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-COMMAND-CHECK',
    title: 'The review-loop goal specifies the requested command',
    async run(ctx) {
      const requested = 'eln self review 43188 --json';
      const relGoal = 'graphs/loop-agents/review-loop/goal.yaml';

      // 1. Live shipped goal.yaml check
      const liveCheck = verifyReviewGoalCommand(join(repoRoot(), relGoal), requested);
      ctx.recorder.event('review-goal-command.live', { file: relGoal, requested, status: liveCheck.status, ok: liveCheck.ok });
      if (!liveCheck.ok) {
        return {
          ok: false,
          diff: `live goal.yaml check failed: ${liveCheck.reason}`,
          reason: liveCheck.reason,
        };
      }

      // 2. Match injection
      const matchPath = join(ctx.universeRoot, 'match', 'goal.yaml');
      mkdirSync(dirname(matchPath), { recursive: true });
      writeFileSync(matchPath, `goal: "이번 캡슐의 일회성 명령: ${requested}"\n`);
      const matchResult = verifyReviewGoalCommand(matchPath, requested);
      ctx.recorder.event('review-goal-command.match', { status: matchResult.status, ok: matchResult.ok });

      // 3. Mismatch injection
      const mismatchPath = join(ctx.universeRoot, 'mismatch', 'goal.yaml');
      mkdirSync(dirname(mismatchPath), { recursive: true });
      writeFileSync(mismatchPath, 'goal: "이번 캡슐의 일회성 명령: eln self review 43188 --json --extra"\n');
      const mismatchResult = verifyReviewGoalCommand(mismatchPath, requested);
      ctx.recorder.event('review-goal-command.mismatch', { status: mismatchResult.status, ok: mismatchResult.ok });

      // 4. Read failure injection -> observable '확인 불가'
      const unreadablePath = join(ctx.universeRoot, 'missing', 'goal.yaml');
      const unreadableResult = verifyReviewGoalCommand(unreadablePath, requested);
      ctx.recorder.event('review-goal-command.unreadable', {
        status: unreadableResult.status,
        ok: unreadableResult.ok,
        observable: unreadableResult.status === 'unreadable' ? unreadableResult.observable : null,
      });

      const verified = matchResult.status === 'pass'
        && mismatchResult.status === 'fail'
        && unreadableResult.status === 'unreadable'
        && unreadableResult.observable === '확인 불가';

      return verified
        ? { ok: true, measurement: 'match=pass mismatch=fail unreadable=확인 불가' }
        : { ok: false, diff: `Unexpected predicate outcome: match=${matchResult.status} mismatch=${mismatchResult.status} unreadable=${unreadableResult.status}` };
    },
  },
];
