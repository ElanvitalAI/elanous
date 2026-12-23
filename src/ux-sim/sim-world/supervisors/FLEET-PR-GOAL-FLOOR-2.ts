import { join } from 'node:path';
import { fileDeskStore, handleGoalFloorMissRefusal, readGoalFloorRelaunch } from '../../../kit/gate-desk/index.js';
import { assessCriterionForSign } from '../../../kit/requirement-judge/sign-decision.js';
import { extractGoalFloor } from '../../../self-implement/goal-elaborate.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const nowMs = 1_700_000_000_000;
  const deskRoot = join(ctx.universeRoot, 'gate-desk');
  const store = fileDeskStore(deskRoot, () => nowMs);

  const goal = [
    '# WIN-ONBOARD-DOCTOR-NATIVE-WSL',
    '신설: src/cli/doctor-onboarding.ts',
    '필수 옵션: --onboarding',
  ].join('\n');
  const floor = extractGoalFloor(goal);

  const decision = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding works',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: floor,
      prDiff: {
        files: ['src/cli/doctor-readiness.ts'],
        addedFiles: [],
        diffText: '+copy tweak\n',
      },
    },
    { decompose: undefined, judge: undefined },
  );

  // Dispatch failure must not be recorded as relaunched.
  const failedAttempt = handleGoalFloorMissRefusal(
    store,
    { cellId: 'FLEET-PR-GOAL-FLOOR', goal, pr: 44986, head: 'a'.repeat(40), decision, floor },
    nowMs,
    () => ({ ok: false, error: 'desk-busy' }),
  );
  if (failedAttempt.action !== 'relaunch-failed' || !failedAttempt.keepDraft || failedAttempt.landAllowed) {
    return fail('expected-relaunch-failed', failedAttempt);
  }
  if (readGoalFloorRelaunch(store, 'FLEET-PR-GOAL-FLOOR', 44986) !== null) {
    return fail('failed-attempt-must-not-persist-relaunched', {});
  }

  let dispatches = 0;
  const first = handleGoalFloorMissRefusal(
    store,
    { cellId: 'FLEET-PR-GOAL-FLOOR', goal, pr: 44986, head: 'a'.repeat(40), decision, floor },
    nowMs + 1000,
    (req) => {
      dispatches++;
      return { ok: true, runId: `relaunch-${req.cellId}-${req.pr}` };
    },
  );
  if (
    first.action !== 'relaunched' ||
    !first.keepDraft ||
    first.landAllowed ||
    !first.goalWithFloor.includes('src/cli/doctor-onboarding.ts') ||
    !first.goalWithFloor.includes('--onboarding') ||
    dispatches !== 1
  ) {
    return fail('expected-first-relaunch', { first, dispatches });
  }

  // Second invocation for the same cell & PR must NOT relaunch a second time.
  const second = handleGoalFloorMissRefusal(
    store,
    { cellId: 'FLEET-PR-GOAL-FLOOR', goal, pr: 44986, head: 'a'.repeat(40), decision, floor },
    nowMs + 2000,
    () => {
      dispatches++;
      return { ok: true, runId: 'should-not-run' };
    },
  );
  if (second.action !== 'already-relaunched' || !second.keepDraft || second.landAllowed || dispatches !== 1) {
    return fail('expected-already-relaunched-once', { second, dispatches });
  }

  ctx.recorder.event('goal-floor-relaunch-checked', {
    relaunchKey: first.relaunchKey,
    keepDraft: first.keepDraft,
    landAllowed: first.landAllowed,
    dispatches,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-GOAL-FLOOR-2',
  title: 'goal-floor-miss keeps PR in draft and relaunches the same goal once with floor attached',
  run,
}];
