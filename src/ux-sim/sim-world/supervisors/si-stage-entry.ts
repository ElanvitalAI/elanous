import { evaluateHarnessEntryStage } from '../../../harness/harness-cli-command.js';
import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runSiStageEntrySim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dummyContext = {} as StageContext;
  const dummyPrior = {} as StagePrior;

  const missingCreds = await evaluateHarnessEntryStage(
    {
      goal: `goal-s${seed}`,
      substrate: 'pod',
      podPool: `pool-s${seed}`,
      env: {},
    },
    dummyContext,
    dummyPrior,
  );
  if (missingCreds.exit !== 'needs-human' || missingCreds.result.accepted) {
    return {
      ok: false,
      reason: 'pod-missing-creds-not-needs-human',
      diff: JSON.stringify(missingCreds),
    };
  }

  const readyPod = await evaluateHarnessEntryStage(
    {
      goal: `goal-s${seed}`,
      substrate: 'pod',
      podPool: `pool-s${seed}`,
      hasClusterAuth: true,
      hasProviderCredential: true,
    },
    dummyContext,
    dummyPrior,
  );
  if (readyPod.exit !== 'done' || !readyPod.result.accepted) {
    return {
      ok: false,
      reason: 'pod-ready-failed',
      diff: JSON.stringify(readyPod),
    };
  }

  const readyLocal = await evaluateHarnessEntryStage(
    {
      goal: `goal-local-s${seed}`,
      substrate: 'local',
      env: {},
    },
    dummyContext,
    dummyPrior,
  );
  if (readyLocal.exit !== 'done' || !readyLocal.result.accepted) {
    return {
      ok: false,
      reason: 'local-ready-failed',
      diff: JSON.stringify(readyLocal),
    };
  }

  ctx.recorder.event('sup:si-stage-entry', {
    seed,
    missingExit: missingCreds.exit,
    podExit: readyPod.exit,
    localExit: readyLocal.exit,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-SI-STAGE-ENTRY',
    title: 'SI-STAGE-ENTRY: W4 4a entry stage routes unauthenticated --substrate pod to needs-human',
    run: runSiStageEntrySim,
  },
];
