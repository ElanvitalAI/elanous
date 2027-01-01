import { extractGoalFloor } from '../../../self-implement/goal-elaborate.js';
import type { CriterionDecomposition, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { assessCriterionForSign } from '../../../kit/requirement-judge/sign-decision.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

  const decompose = async (_cellId: string, criterion: string): Promise<CriterionDecomposition> => ({
    trusted: true,
    requirements: [{ id: 'R1', text: criterion, classification: 'must' }],
  });
  const judge = async (): Promise<SplitJudgment> => ({
    trusted: true,
    policyVersion: '1',
    requirements: [{ id: 'R1', classification: 'must', fulfilled: true, evidenceIds: ['PR-44986'], reason: 'ok' }],
  });

  const goalWithFloor = [
    '# WIN-ONBOARD-DOCTOR-NATIVE-WSL',
    '신설: src/cli/doctor-onboarding.ts',
    '하한 파일: src/cli/doctor-cli.ts',
    '필수 옵션: --onboarding',
    '필수 장면: supervisors/FLEET-PR-GOAL-FLOOR',
  ].join('\n');
  const floor = extractGoalFloor(goalWithFloor);

  // U1 / C1: #44986 case — 1-line copy PR touching only doctor-readiness.ts
  const missAll = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding works',
      evidence: [{ id: 'PR-44986', text: JSON.stringify({ pr: 44986, files: ['src/cli/doctor-readiness.ts'] }) }],
      goalFloor: floor,
      prDiff: {
        files: ['src/cli/doctor-readiness.ts'],
        addedFiles: [],
        diffText: 'diff --git a/src/cli/doctor-readiness.ts b/src/cli/doctor-readiness.ts\n+const msg = "check onboarding";\n',
      },
    },
    { decompose, judge },
  );
  if (
    missAll.sign ||
    missAll.refusalCode !== 'goal-floor-miss' ||
    !missAll.why.includes('src/cli/doctor-onboarding.ts') ||
    !missAll.why.includes('file:src/cli/doctor-cli.ts') ||
    !missAll.why.includes('--onboarding') ||
    !missAll.why.includes('supervisors/FLEET-PR-GOAL-FLOOR')
  ) {
    return fail('c1-u1-expected-goal-floor-miss', missAll);
  }

  // E2: floor file and scene exist in diff, but required option --onboarding is not registered -> still goal-floor-miss
  const missOption = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding works',
      evidence: [{ id: 'PR-44986', text: JSON.stringify({ pr: 44986 }) }],
      goalFloor: floor,
      prDiff: {
        files: ['src/cli/doctor-onboarding.ts', 'src/cli/doctor-cli.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
        addedFiles: ['src/cli/doctor-onboarding.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
        diffText: 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+export function runOnboarding() {}\n',
      },
    },
    { decompose, judge },
  );
  if (missOption.sign || missOption.refusalCode !== 'goal-floor-miss' || !missOption.why.includes('--onboarding')) {
    return fail('e2-expected-option-miss', missOption);
  }

  // The ordinary required file is independent of newFiles, option, and scene.
  const missFile = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding works',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: floor,
      prDiff: {
        files: ['src/cli/doctor-onboarding.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
        addedFiles: ['src/cli/doctor-onboarding.ts'],
        diffText: 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+program.option("--onboarding");\n',
      },
    },
    { decompose, judge },
  );
  if (missFile.sign || missFile.refusalCode !== 'goal-floor-miss' || !missFile.why.includes('file:src/cli/doctor-cli.ts')) {
    return fail('expected-required-file-miss', missFile);
  }

  // U1: comment or string mentioning --onboarding without registering it -> still goal-floor-miss
  for (const [label, snippet] of [
    ['comment', '+// TODO: support --onboarding\n'],
    ['string', '+const hint = "use --onboarding";\n'],
    ['description-arg', '+program.option("--other", "see --onboarding");\n'],
  ] as const) {
    const unregistered = await assessCriterionForSign(
      {
        cellId: 'FLEET-PR-GOAL-FLOOR',
        criterion: 'doctor --onboarding works',
        evidence: [{ id: 'PR-44986', text: JSON.stringify({ pr: 44986 }) }],
        goalFloor: floor,
        prDiff: {
          files: ['src/cli/doctor-onboarding.ts', 'src/cli/doctor-cli.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
          addedFiles: ['src/cli/doctor-onboarding.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
          diffText: `diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n${snippet}`,
        },
      },
      { decompose, judge },
    );
    if (unregistered.sign || unregistered.refusalCode !== 'goal-floor-miss' || !unregistered.why.includes('--onboarding')) {
      return fail(`u1-expected-unregistered-${label}-miss`, unregistered);
    }
  }

  // E1: a goal with no declared floor -> today's verdict unchanged (GREEN)
  const emptyFloor = extractGoalFloor('# COPY-ONLY\nFix typo in help text');
  const noFloorVerdict = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'help text typo fixed',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: emptyFloor,
      prDiff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+fixed\n' },
    },
    { decompose, judge },
  );
  if (!noFloorVerdict.sign) return fail('e1-expected-unchanged-green', noFloorVerdict);

  // Full floor present -> GREEN
  const fullPass = await assessCriterionForSign(
    {
      cellId: 'FLEET-PR-GOAL-FLOOR',
      criterion: 'doctor --onboarding works',
      evidence: [{ id: 'PR-44986', text: '{}' }],
      goalFloor: floor,
      prDiff: {
        files: ['src/cli/doctor-onboarding.ts', 'src/cli/doctor-cli.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
        addedFiles: ['src/cli/doctor-onboarding.ts', 'src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'],
        diffText: 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+program.option("--onboarding", "onboarding");\n',
      },
    },
    { decompose, judge },
  );
  if (!fullPass.sign) return fail('expected-full-floor-green', fullPass);

  ctx.recorder.event('goal-floor-checked', {
    c1Refused: !missAll.sign,
    e2Refused: !missOption.sign,
    e1Green: noFloorVerdict.sign,
    fullGreen: fullPass.sign,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-GOAL-FLOOR',
  title: 'Fleet PR missing declared goal floor is refused with goal-floor-miss',
  run,
}];
