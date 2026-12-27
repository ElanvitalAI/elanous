import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore, handleGoalFloorMissRefusal } from '../../../kit/gate-desk/index.js';
import type { PrDiffFloorInput } from '../../../kit/requirement-judge/sign-decision.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const CELL_ID = 'FLEET-PR-GOAL-FLOOR';
const SCENE_FILE = 'src/ux-sim/sim-world/supervisors/promise-kept-fleet-pr-goal-floor.ts';

async function runTickCase(
  ctx: SimWorldScenarioContext,
  name: string,
  opts: { goal: string; merged: boolean; diff: PrDiffFloorInput },
) {
  const head = 'b'.repeat(40);
  let cell: CellIn = {
    id: CELL_ID,
    title: opts.goal,
    status: 'yellow',
    owner: 'OP',
    evidence: opts.merged ? '#44986 merged' : '#44986',
    doneCriterion: 'doctor --verbose and --onboarding work',
    updatedAt: '2026-12-25T00:00:00.000Z',
    updatedBy: 'HAND-14',
  };
  const facts = new Map<number, PrFacts>([[
    44986,
    {
      pr: 44986,
      merged: opts.merged,
      landedHead: head,
      files: [...opts.diff.files],
      securityFindings: [],
      binding: { declared: [CELL_ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: {
        head,
        dir: `PREGATE-GREEN/44986-${head.slice(0, 12)}-host-a`,
        focusedFiles: 1,
        focused: { pass: 1, fail: 0 },
        grade: 'L2',
        focusedExit: 0,
      },
    },
  ]]);
  const dispatched: Array<{ cellId: string; pr: number; goalWithFloor: string }> = [];
  const store = fileDeskStore(join(ctx.universeRoot, `${name}-desk`), () => 1_700_000_000_000);
  const ports: ButlerPorts = {
    memory: fileMemory(join(ctx.universeRoot, `${name}-mem`)),
    merged: new Set(opts.merged ? [44986] : []),
    sign: (_id, evidence, _expected, attribution) => {
      cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy };
    },
    readCell: () => cell,
    freshFacts: () => facts,
    expireHolds: () => [],
    post: () => null,
    answerHand: () => null,
    escalateHand: () => null,
    goalFloorInput: (cellId, fact) => (cellId === CELL_ID && fact.pr === 44986 ? { goal: opts.goal, diff: opts.diff } : null),
    goalFloorRefusal: (input) => {
      handleGoalFloorMissRefusal(store, input, 1_700_000_000_000, (req) => {
        dispatched.push(req);
        return { ok: true, runId: `relaunch-${req.cellId}-${req.pr}` };
      });
    },
    decomposeCriterion: async (_id, text) => ({
      trusted: true,
      requirements: [{ id: 'R1', text, classification: 'must' }],
    }),
    judgeCriterion: async (input) => ({
      trusted: true,
      policyVersion: '1',
      requirements: input.requirements.map((q) => ({
        id: q.id,
        classification: 'must',
        fulfilled: true,
        evidenceIds: ['PR-44986'],
        reason: 'ok',
      })),
    }),
  };
  const view: ButlerView = {
    now: new Date('2026-12-25T01:00:00.000Z'),
    version: '0.4.28',
    cells: [cell],
    prFacts: facts,
    holds: [],
    blocks: [],
    hands: [],
  };
  const tick1 = await runTick(view, ports);
  const tick2 = opts.merged ? tick1 : await runTick(view, ports);
  return { tick: tick1, tick2, dispatched, cellStatus: cell.status };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  const verboseGoal = [
    '# PROMISE-KEPT-VERBOSE',
    '신설: src/cli/doctor-onboarding.ts',
    '필수 옵션: --verbose',
    '필수 장면: supervisors/PROMISE-KEPT-FLEET-PR-GOAL-FLOOR',
  ].join('\n');

  // U1: Added comment or string mentioning --verbose must NOT satisfy the required option floor.
  for (const [label, diffText] of [
    ['comment', 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+// TODO: wire --verbose\n'],
    ['string', 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+const help = "pass --verbose";\n'],
    ['desc-arg', 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+program.option("--other", "see --verbose");\n'],
  ] as const) {
    const res = await runTickCase(ctx, `u1-${label}`, {
      goal: verboseGoal,
      merged: false,
      diff: {
        files: ['src/cli/doctor-onboarding.ts', SCENE_FILE],
        addedFiles: ['src/cli/doctor-onboarding.ts', SCENE_FILE],
        diffText,
      },
    });
    const why = res.tick.signRefused.find((r) => r.cell === CELL_ID)?.why ?? '';
    if (
      res.tick.signed.includes(CELL_ID) ||
      res.cellStatus !== 'yellow' ||
      !why.includes('goal-floor-miss') ||
      !why.includes('option:--verbose') ||
      res.dispatched.length !== 1
    ) {
      return fail(`u1-${label}-must-refuse-unregistered-option`, {
        signed: res.tick.signed,
        refused: res.tick.signRefused,
        cellStatus: res.cellStatus,
        dispatched: res.dispatched.length,
      });
    }
  }

  // C1 / C2: Copy-only PR missing src/cli/doctor-onboarding.ts and --onboarding is refused, relaunched once, and stays unlanded.
  const onboardingGoal = [
    '# WIN-ONBOARD-DOCTOR-NATIVE-WSL',
    '신설: src/cli/doctor-onboarding.ts',
    '필수 옵션: --onboarding',
    '필수 장면: supervisors/PROMISE-KEPT-FLEET-PR-GOAL-FLOOR',
  ].join('\n');
  const copyOnly = await runTickCase(ctx, 'c1-copy-only', {
    goal: onboardingGoal,
    merged: false,
    diff: {
      files: ['src/cli/doctor-readiness.ts'],
      addedFiles: [],
      diffText: 'diff --git a/src/cli/doctor-readiness.ts b/src/cli/doctor-readiness.ts\n+const msg = "check onboarding";\n',
    },
  });
  const copyWhy = copyOnly.tick.signRefused.find((r) => r.cell === CELL_ID)?.why ?? '';
  if (
    copyOnly.tick.signed.includes(CELL_ID) ||
    copyOnly.cellStatus !== 'yellow' ||
    !copyWhy.includes('goal-floor-miss') ||
    !copyWhy.includes('newFiles:src/cli/doctor-onboarding.ts') ||
    !copyWhy.includes('option:--onboarding') ||
    !copyWhy.includes('scene:supervisors/PROMISE-KEPT-FLEET-PR-GOAL-FLOOR') ||
    copyOnly.dispatched.length !== 1 ||
    copyOnly.dispatched[0]?.cellId !== CELL_ID ||
    !copyOnly.dispatched[0]?.goalWithFloor.includes('src/cli/doctor-onboarding.ts')
  ) {
    return fail('c1-c2-copy-only-must-refuse-and-relaunch-once', copyOnly);
  }

  // C1 (registered): When newFiles, scene, and registered option (.option) are present, the judge signs GREEN.
  const registered = await runTickCase(ctx, 'c1-registered-green', {
    goal: verboseGoal,
    merged: true,
    diff: {
      files: ['src/cli/doctor-onboarding.ts', SCENE_FILE],
      addedFiles: ['src/cli/doctor-onboarding.ts', SCENE_FILE],
      diffText: 'diff --git a/src/cli/doctor-onboarding.ts b/src/cli/doctor-onboarding.ts\n+program.option("--verbose", "verbose output");\n',
    },
  });
  if (!registered.tick.signed.includes(CELL_ID) || registered.cellStatus !== 'green') {
    return fail('c1-registered-option-must-sign-green', registered);
  }

  // E1: A goal with no declared floor retains today's GREEN verdict.
  const noFloor = await runTickCase(ctx, 'e1-no-floor', {
    goal: '# COPY-ONLY\nFix typo in help text.',
    merged: true,
    diff: {
      files: ['src/cli/doctor-readiness.ts'],
      addedFiles: [],
      diffText: '+const msg = "fixed";\n',
    },
  });
  if (!noFloor.tick.signed.includes(CELL_ID) || noFloor.cellStatus !== 'green') {
    return fail('e1-no-floor-must-sign-green', noFloor);
  }

  ctx.recorder.event('promise-kept-fleet-pr-goal-floor', {
    u1Refused: true,
    c1RefusedAndRelaunchedOnce: copyOnly.dispatched.length === 1,
    registeredGreen: registered.cellStatus === 'green',
    noFloorGreen: noFloor.cellStatus === 'green',
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FLEET-PR-GOAL-FLOOR',
  title: 'Fleet PRs pass goal floor only when required options are registered, not merely mentioned',
  run,
}];
