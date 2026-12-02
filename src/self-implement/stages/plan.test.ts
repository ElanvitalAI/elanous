import { describe, expect, test } from 'bun:test';
import { executeHarnessPlanStage } from '../../harness/harness-plan-rfc.js';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  createPlanStage,
  loadGoalPlanStagePolicy,
  parseGoalPlanStagePolicy,
  runPlanStage,
} from './plan.js';

function fakeContext(runId: string): StageContext {
  return {
    identity: { runId, source: 'explicit' },
  } as unknown as StageContext;
}

const EMPTY_PRIOR = {} as StagePrior;

describe('GOAL-PLAN-STAGE (W1 1b)', () => {
  test('loads declarative YAML policy and validates required fields', () => {
    const policy = loadGoalPlanStagePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(Number.isInteger(policy.minMarkdownChars)).toBe(true);
    expect(Number.isInteger(policy.maxOpenQuestionsForDone)).toBe(true);
    expect(() => parseGoalPlanStagePolicy(null)).toThrow();
    expect(() => parseGoalPlanStagePolicy({})).toThrow();
  });

  test('executes real plan stage via runHarnessPlanRfc and returns done with structured evidence and empty patch', async () => {
    let writtenPath = '';
    let writtenBody = '';
    const stage = createPlanStage({
      rfcDeps: {
        rootDir: '/tmp/plan-stage-repo',
        now: () => new Date(Date.UTC(2026, 11, 1)),
        exists: () => false,
        author: async ({ goal }) => ({
          title: goal,
          arcs: [],
          markdown: `# RFC: ${goal}\n\n## Design\nReal executable plan stage artifact.\n`,
          openQuestions: [],
        }),
        resolve: async () => '',
        write: (p, md) => {
          writtenPath = p;
          writtenBody = md;
        },
        print: () => {},
        env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
      },
    });

    const out = await stage({
      ask: { goal: 'Add executable plan stage' },
      context: fakeContext('run-plan-done'),
      prior: EMPTY_PRIOR,
    });

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('done');
    expect(out.result.stage).toBe('plan');
    expect(out.result.rfc?.path).toContain('docs/RFC-');
    expect(writtenPath).toContain('/tmp/plan-stage-repo/docs/RFC-');
    expect(writtenBody).toContain('Real executable plan stage artifact');
    expect(out.evidence.executed).toBe(true);
    expect(out.evidence.stage).toBe('plan');
    expect(out.patch).toEqual([]);
  });

  test('routes unresolved openQuestions to needs-human and short RFC markdown to rework', async () => {
    const needsHumanOut = await runPlanStage(
      {
        ask: { goal: 'Ambiguous architecture goal', dryRun: true },
        context: fakeContext('run-plan-questions'),
        prior: EMPTY_PRIOR,
      },
      {
        rfcDeps: {
          rootDir: '/tmp/plan-stage-repo',
          now: () => new Date(Date.UTC(2026, 11, 1)),
          exists: () => false,
          author: async () => ({
            title: 'Ambiguous architecture goal',
            arcs: [],
            markdown: '# RFC: Ambiguous architecture goal\n\nNeeds human sign-off on storage backend.\n',
            openQuestions: ['Which storage backend should be primary?'],
          }),
          resolve: async () => '',
          print: () => {},
          env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
        },
      },
    );
    expect(needsHumanOut.exit).toBe('needs-human');
    expect(needsHumanOut.outcome).toBe('needs-human');
    expect(needsHumanOut.evidence.openQuestionCount).toBe(1);

    const reworkOut = await runPlanStage(
      {
        ask: { goal: 'Too short RFC', dryRun: true },
        context: fakeContext('run-plan-rework'),
        prior: EMPTY_PRIOR,
      },
      {
        rfcDeps: {
          rootDir: '/tmp/plan-stage-repo',
          now: () => new Date(Date.UTC(2026, 11, 1)),
          exists: () => false,
          author: async () => ({
            title: 'Short',
            arcs: [],
            markdown: '# Short',
            openQuestions: [],
          }),
          resolve: async () => '',
          print: () => {},
          env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
        },
      },
    );
    expect(reworkOut.exit).toBe('rework');
    expect(reworkOut.outcome).toBe('rework');
  });

  test('classifies RFC collision, child harness space guard, and empty goal fail-closed', async () => {
    const emptyOut = await runPlanStage({
      ask: { goal: '   ' },
      context: fakeContext('run-plan-empty'),
      prior: EMPTY_PRIOR,
    });
    expect(emptyOut.exit).toBe('failed');
    expect(emptyOut.outcome).toBe('invalid-goal');

    const collisionOut = await runPlanStage(
      {
        ask: { goal: 'Existing RFC' },
        context: fakeContext('run-plan-collision'),
        prior: EMPTY_PRIOR,
      },
      {
        rfcDeps: {
          rootDir: '/tmp/plan-stage-repo',
          now: () => new Date(Date.UTC(2026, 11, 1)),
          exists: () => true,
          print: () => {},
          env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv,
        },
      },
    );
    expect(collisionOut.exit).toBe('needs-human');
    expect(collisionOut.outcome).toBe('rfc-collision');

    const bridge = await executeHarnessPlanStage(
      'Child blocked',
      { dryRun: true },
      { env: { NODE_ENV: 'test', ELANOUS_HARNESS_SPACE_ID: 'child-space-1' } as NodeJS.ProcessEnv },
    );
    expect(bridge.ok).toBe(false);
  });
});
