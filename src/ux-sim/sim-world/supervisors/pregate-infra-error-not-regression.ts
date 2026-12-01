// SIM-WORLD supervisors · PREGATE-INFRA-ERROR-NOT-REGRESSION:
// Verifies structured sandbox-failed/infra-error outcomes classify as UNMEASURED_HOST_DEFECT (not regression)
// and hosts without network-isolation receive 0 sim assignments.
import {
  assignSimScenariosToHosts,
  classifyPregateFocusedVerdict,
  loadPregateInfraVerdictPolicy,
} from '../../../../scripts/release-loop/pregate-infra-verdict.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadPregateInfraVerdictPolicy();
  const badHost = `runner-no-netns-${ctx.seed}`;
  const goodHost = `runner-isolated-${ctx.seed}`;

  const infraVerdict = classifyPregateFocusedVerdict(
    [
      { scenarioId: `sc-ok-${ctx.seed}`, hostId: goodHost, outcome: 'pass' },
      { scenarioId: `sc-sbx-${ctx.seed}`, hostId: badHost, outcome: 'sandbox-failed' },
      { scenarioId: `sc-inf-${ctx.seed}`, hostId: badHost, outcome: 'infra-error' },
    ],
    { policy },
  );

  const regVerdict = classifyPregateFocusedVerdict(
    [
      { scenarioId: `sc-reg-${ctx.seed}`, hostId: goodHost, outcome: 'fail' },
      { scenarioId: `sc-sbx-${ctx.seed}`, hostId: badHost, outcome: 'sandbox-failed' },
    ],
    { policy },
  );

  const schedule = assignSimScenariosToHosts(
    [`sc-1-${ctx.seed}`, `sc-2-${ctx.seed}`],
    [
      { hostId: badHost, capabilities: ['bun'], healthy: true },
      { hostId: goodHost, capabilities: ['bun', 'network-isolation'], healthy: true },
    ],
    { policy },
  );

  const obs = {
    infraVerdictCode: infraVerdict.verdict,
    infraIsRegression: infraVerdict.isRegression,
    regVerdictCode: regVerdict.verdict,
    regIsRegression: regVerdict.isRegression,
    badHostAssignedCount: schedule.assignments.filter((a) => a.hostId === badHost).length,
    goodHostAssignedCount: schedule.assignments.filter((a) => a.hostId === goodHost).length,
  };
  ctx.recorder.event('sup:pregate-infra-error-not-regression', obs);

  const want = {
    infraVerdictCode: 'UNMEASURED_HOST_DEFECT',
    infraIsRegression: false,
    regVerdictCode: 'FOCUSED_NEW_FAILURE',
    regIsRegression: true,
    badHostAssignedCount: 0,
    goodHostAssignedCount: 2,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'pregate-infra-error-not-regression-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-PREGATE-INFRA-ERROR-NOT-REGRESSION',
    title:
      'Pregate classifies sandbox-failed and infra-error as UNMEASURED_HOST_DEFECT rather than FOCUSED_NEW_FAILURE and excludes incapable sim hosts',
    run: runScene,
  },
];
