import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeHealRecoverStage, type FailureEvent } from '../../../self-implement/heal-intake.js';
import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import { loadSiStageRecoverPolicy } from '../../../self-implement/stages/recover.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runSiStageRecoverSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = mkdtempSync(join(tmpdir(), `sim-si-recover-s${seed}-`));
  const dummyContext = {} as StageContext;
  const dummyPrior = {} as StagePrior;
  const policy = loadSiStageRecoverPolicy();
  const ev: FailureEvent = {
    source: 'harness-run',
    kind: 'gate-failed',
    ref: `cell:RECOVER-S${seed}`,
    summary: `seed ${seed} failure`,
    at: new Date().toISOString(),
  };

  try {
    let relaunches = 0;
    const first = await executeHealRecoverStage(
      {
        event: ev,
        stateRoot,
        env: {},
        policy,
        relaunch: () => {
          relaunches += 1;
          return { ok: true, runId: `relaunch-s${seed}` };
        },
      },
      dummyContext,
      dummyPrior,
    );
    if (first.exit !== 'done' || first.outcome !== 'recovered-relaunched' || relaunches !== 1) {
      return { ok: false, reason: 'initial-relaunch-failed', diff: JSON.stringify({ first, relaunches }) };
    }

    const dup = await executeHealRecoverStage(
      {
        event: ev,
        stateRoot,
        env: {},
        policy,
        relaunch: () => {
          relaunches += 1;
          return { ok: true, runId: 'unexpected' };
        },
      },
      dummyContext,
      dummyPrior,
    );
    if (dup.exit !== 'done' || !dup.result.folded || relaunches !== 1) {
      return { ok: false, reason: 'duplicate-not-folded', diff: JSON.stringify({ dup, relaunches }) };
    }

    const capped = await executeHealRecoverStage(
      {
        event: { ...ev, ref: `cell:CAP-S${seed}` },
        stateRoot,
        attemptCount: policy.maxRelaunchAttempts,
        env: {},
        policy,
      },
      dummyContext,
      dummyPrior,
    );
    if (capped.exit !== 'needs-human' || capped.outcome !== 'recovery-budget-exhausted') {
      return { ok: false, reason: 'cap-not-escalated', diff: JSON.stringify(capped) };
    }

    ctx.recorder.event('sup:si-stage-recover', {
      seed,
      relaunches,
      cappedExit: capped.exit,
    });
    return { ok: true };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-SI-STAGE-RECOVER',
    title: 'SI-STAGE-RECOVER: W4 4d recovery stage relaunch, duplicate fold, and cap escalation',
    run: runSiStageRecoverSim,
  },
];
