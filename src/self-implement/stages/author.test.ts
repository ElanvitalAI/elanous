import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  classifyAuthorPreflightAttempt,
  createAuthorStage,
  isAuthorDecisionGrounded,
  loadGoalAuthorStagePolicy,
  parseGoalAuthorStagePolicy,
  runAuthorStage,
} from './author.js';

function fakeContext(runId: string): StageContext {
  return {
    identity: { runId, source: 'explicit' },
  } as unknown as StageContext;
}

const EMPTY_PRIOR = {} as StagePrior;

describe('GOAL-AUTHOR-STAGE (W1 1a)', () => {
  test('loads declarative YAML policy and validates required fields', () => {
    const policy = loadGoalAuthorStagePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.maxAttempts).toBe(2);
    expect(() => parseGoalAuthorStagePolicy(null)).toThrow();
    expect(() => parseGoalAuthorStagePolicy({})).toThrow();
    const nonPositive = 0;
    expect(() => parseGoalAuthorStagePolicy({ version: 1, max_attempts: nonPositive })).toThrow();
  });

  test('literal verdict convergence: {grounded:false, attempt:1} -> rework, attempt:2 -> needs-human', () => {
    expect(classifyAuthorPreflightAttempt({ grounded: false, attempt: 1 })).toEqual({
      exit: 'rework',
      outcome: 'rework',
      reason: 'authoring ungrounded (no target paths); retry permitted',
    });
    expect(classifyAuthorPreflightAttempt({ grounded: false, attempt: 2 })).toEqual({
      exit: 'needs-human',
      outcome: 'needs-human',
      reason: 'authoring ungrounded after retry budget exhausted',
    });
    expect(classifyAuthorPreflightAttempt({ grounded: true, attempt: 1 }).exit).toBe('done');
    expect(classifyAuthorPreflightAttempt({ grounded: true, attempt: 2 }).exit).toBe('done');
    expect(classifyAuthorPreflightAttempt({ grounded: true, attempt: 1, timeboxStopped: true })).toEqual({
      exit: 'needs-human',
      outcome: 'not-grounded',
      reason: 'authoring stopped by grounding timebox',
    });
  });

  test('createAuthorStage executes attempts 1 and 2 and converges ungrounded runs to rework then needs-human', async () => {
    const stage = createAuthorStage<{ readonly blockers: readonly string[] }>({
      runAttempt: async (ask) => ({
        kind: 'authored',
        goalFile: `/tmp/goal-attempt-${ask.attempt}.md`,
        decision: { blockers: ['no-target-paths'] },
        grounded: false,
      }),
    });

    const first = await stage({
      ask: { askText: 'Fix missing component without path', attempt: 1 },
      context: fakeContext('run-author-rework'),
      prior: EMPTY_PRIOR,
    });
    expect(first.exit).toBe('rework');
    expect(first.outcome).toBe('rework');
    expect(first.result).toMatchObject({
      stage: 'author',
      attempt: 1,
      grounded: false,
      goalFile: '/tmp/goal-attempt-1.md',
      timeboxStopped: false,
    });
    expect(first.evidence.receipt).toEqual({ grounded: false, attempt: 1, exit: 'rework' });
    expect(first.patch).toEqual([]);

    const second = await stage({
      ask: { askText: 'Fix missing component without path', attempt: 2 },
      context: fakeContext('run-author-needs-human'),
      prior: EMPTY_PRIOR,
    });
    expect(second.exit).toBe('needs-human');
    expect(second.outcome).toBe('needs-human');
    expect(second.result).toMatchObject({
      stage: 'author',
      attempt: 2,
      grounded: false,
      goalFile: '/tmp/goal-attempt-2.md',
      timeboxStopped: false,
    });
    expect(second.evidence.receipt).toEqual({ grounded: false, attempt: 2, exit: 'needs-human' });
    expect(second.patch).toEqual([]);
  });

  test('attempt 2 succeeds with done once re-grounding supplies target paths, and timebox stops as needs-human', async () => {
    const groundedStage = createAuthorStage<{ readonly paths: readonly string[] }>({
      runAttempt: async (ask) => ({
        kind: 'authored',
        goalFile: `/tmp/goal-${ask.attempt}.md`,
        decision: { paths: [...(ask.machineSuggestedTargetPaths ?? [])] },
        grounded: (ask.machineSuggestedTargetPaths?.length ?? 0) > 0,
      }),
    });

    const retryDone = await groundedStage({
      ask: { askText: 'Add stage wrapper', attempt: 2, machineSuggestedTargetPaths: ['src/self-implement/stages/author.ts'] },
      context: fakeContext('run-author-done'),
      prior: EMPTY_PRIOR,
    });
    expect(retryDone.exit).toBe('done');
    expect(retryDone.outcome).toBe('done');
    expect(retryDone.evidence.receipt).toEqual({ grounded: true, attempt: 2, exit: 'done' });

    const timeboxOut = await runAuthorStage(
      { ask: { askText: 'Timed out ask', attempt: 1 }, context: fakeContext('run-author-timebox'), prior: EMPTY_PRIOR },
      { runAttempt: async () => ({ kind: 'stopped-by-timebox', goalFile: '/tmp/timed-out.md' }) },
    );
    expect(timeboxOut.exit).toBe('needs-human');
    expect(timeboxOut.outcome).toBe('not-grounded');
    expect(timeboxOut.result.timeboxStopped).toBe(true);
    expect(timeboxOut.result.decision).toBeNull();
  });

  test('fails closed on empty askText, missing runner, or thrown authoring errors and distinguishes grounded decisions', async () => {
    const emptyAsk = await runAuthorStage({
      ask: { askText: '   ' },
      context: fakeContext('run-empty'),
      prior: EMPTY_PRIOR,
    });
    expect(emptyAsk.exit).toBe('failed');
    expect(emptyAsk.outcome).toBe('invalid-ask');

    const noRunner = await runAuthorStage({
      ask: { askText: 'Valid ask' },
      context: fakeContext('run-no-runner'),
      prior: EMPTY_PRIOR,
    });
    expect(noRunner.exit).toBe('failed');
    expect(noRunner.outcome).toBe('missing-runner');

    const thrown = await runAuthorStage(
      { ask: { askText: 'Valid ask' }, context: fakeContext('run-throws'), prior: EMPTY_PRIOR },
      { runAttempt: async () => { throw new Error('author exploded'); } },
    );
    expect(thrown.exit).toBe('failed');
    expect(thrown.result.reason).toContain('author exploded');

    expect(isAuthorDecisionGrounded([{ kind: 'no-target-paths' }], false, false)).toBe(false);
    expect(isAuthorDecisionGrounded([{ kind: 'no-target-paths' }], true, false)).toBe(true);
    expect(isAuthorDecisionGrounded([{ kind: 'no-target-paths' }], false, true)).toBe(true);
    expect(isAuthorDecisionGrounded([{ kind: 'open-pr' }], false, false)).toBe(true);
  });

  test('src/self-dev/ask-launch-flow.ts routes authorAndPreflight through createAuthorStage', () => {
    const flow = readFileSync(join(import.meta.dir, '../../self-dev/ask-launch-flow.ts'), 'utf8');
    expect(flow).toContain("from '../self-implement/stages/author.js'");
    expect(flow).toContain('createAuthorStage');
  });
});
