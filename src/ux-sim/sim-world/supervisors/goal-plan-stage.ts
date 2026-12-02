import { join } from 'node:path';
import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import { createPlanStage } from '../../../self-implement/stages/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGoalPlanStageSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const fakeCtx = { identity: { runId: `plan-sim-s${seed}`, source: 'explicit' } } as unknown as StageContext;
  const emptyPrior = {} as StagePrior;
  const rootDir = join(ctx.universeRoot, `plan-repo-s${seed}`);
  const fixedNow = () => new Date(Date.UTC(2026, 11, seed));
  const simEnv = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;

  // 1. Complete RFC -> exit done
  const stageDone = createPlanStage({
    rfcDeps: {
      rootDir,
      now: fixedNow,
      exists: () => false,
      author: async ({ goal }) => ({
        title: goal,
        arcs: [],
        markdown: `# RFC: ${goal}\n\nSeed ${seed} detailed architecture plan specification.\n`,
        openQuestions: [],
      }),
      resolve: async () => '',
      write: () => {},
      print: () => {},
      env: simEnv,
    },
  });
  const doneOut = await stageDone({ ask: { goal: `Seed ${seed} goal` }, context: fakeCtx, prior: emptyPrior });
  if (doneOut.exit !== 'done' || doneOut.evidence.executed !== true) {
    return { ok: false, reason: 'plan-done-failed', diff: JSON.stringify(doneOut) };
  }

  // 2. Open questions -> exit needs-human
  const stageAsk = createPlanStage({
    rfcDeps: {
      rootDir,
      now: fixedNow,
      exists: () => false,
      author: async ({ goal }) => ({
        title: goal,
        arcs: [],
        markdown: `# RFC: ${goal}\n\nSeed ${seed} requires clarification before implementation.\n`,
        openQuestions: [`Seed ${seed} confirmation needed?`],
      }),
      resolve: async () => '',
      print: () => {},
      env: simEnv,
    },
  });
  const askOut = await stageAsk({ ask: { goal: `Seed ${seed} clarify`, dryRun: true }, context: fakeCtx, prior: emptyPrior });
  if (askOut.exit !== 'needs-human') {
    return { ok: false, reason: 'plan-needs-human-failed', diff: JSON.stringify(askOut) };
  }

  // 3. Short RFC -> exit rework
  const stageShort = createPlanStage({
    rfcDeps: {
      rootDir,
      now: fixedNow,
      exists: () => false,
      author: async () => ({ title: 'tiny', arcs: [], markdown: '# tiny', openQuestions: [] }),
      resolve: async () => '',
      print: () => {},
      env: simEnv,
    },
  });
  const shortOut = await stageShort({ ask: { goal: `Seed ${seed} tiny`, dryRun: true }, context: fakeCtx, prior: emptyPrior });
  if (shortOut.exit !== 'rework') {
    return { ok: false, reason: 'plan-rework-failed', diff: JSON.stringify(shortOut) };
  }

  ctx.recorder.event('sup:goal-plan-stage', {
    seed,
    donePath: doneOut.result.rfc?.path,
    askExit: askOut.exit,
    shortExit: shortOut.exit,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GOAL-PLAN-STAGE',
    title: 'GOAL-PLAN-STAGE: executable W1 1b plan stage routing done, needs-human, and rework',
    run: runGoalPlanStageSim,
  },
];
