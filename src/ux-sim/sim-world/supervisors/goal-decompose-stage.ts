import { join } from 'node:path';
import {
  createDecomposeStage,
  createFileDecomposeLaunchLedger,
} from '../../../self-implement/stages/decompose.js';
import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGoalDecomposeStageSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const parentRunId = `decompose-sim-s${seed}`;
  const fakeCtx = { identity: { runId: parentRunId, source: 'explicit' } } as unknown as StageContext;
  const emptyPrior = {} as StagePrior;
  const ledgerPath = join(ctx.universeRoot, `decompose-ledger-s${seed}.json`);

  let spawnCount = 0;
  const makeStage = () =>
    createDecomposeStage({
      decompose: async () => {
        const goals = [
          { id: `s${seed}-p1`, feature: `Seed ${seed} piece 1` },
          { id: `s${seed}-p2`, feature: `Seed ${seed} piece 2` },
          { id: `s${seed}-p3`, feature: `Seed ${seed} piece 3` },
        ];
        return {
          goals,
          decomposition: {
            recommendedMaxTasks: goals.length,
            actualTaskCount: goals.length,
            truncatedAtHardMax: false,
            exceededRecommendedMax: false,
            outcome: 'decomposed',
          },
        };
      },
      ledger: createFileDecomposeLaunchLedger(ledgerPath),
      launchChild: ({ index }) => {
        spawnCount += 1;
        return { childRunId: `sim-s${seed}-child-${index + 1}` };
      },
    });

  const first = await makeStage()({ ask: { feature: `Seed ${seed} feature` }, context: fakeCtx, prior: emptyPrior });
  if (first.exit !== 'done' || first.result.launchedCount !== 3 || first.result.totalChildren !== 3) {
    return { ok: false, reason: 'first-launch-failed', diff: JSON.stringify(first) };
  }

  const rerun = await makeStage()({ ask: { feature: `Seed ${seed} feature` }, context: fakeCtx, prior: emptyPrior });
  if (rerun.exit !== 'done' || rerun.result.launchedCount !== 0 || rerun.result.reusedCount !== 3 || rerun.result.totalChildren !== 3 || spawnCount !== 3) {
    return { ok: false, reason: 'idempotent-rerun-failed', diff: JSON.stringify({ rerun, spawnCount }) };
  }

  ctx.recorder.event('sup:goal-decompose-stage', {
    seed,
    spawnCount,
    totalChildren: rerun.result.totalChildren,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GOAL-DECOMPOSE-STAGE',
    title: 'GOAL-DECOMPOSE-STAGE: W1 1c decompose 3 pieces -> 3 children, idempotent rerun stays at 3',
    run: runGoalDecomposeStageSim,
  },
];
