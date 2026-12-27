// JUDGE-UP-SCENE-RED-0-4-24 — Reproduce scene-red on RAIL-GRAPH-TRIGGER-CONDITION-STALE and verify upstream fix prevents recurrence.
// S: Before #52552 (672db07c04), GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.yaml registered RAIL-GRAPH-TRIGGER-CONDITION-STALE and
//    GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.json expected it green, while GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.ts did not export
//    RAIL-GRAPH-TRIGGER-CONDITION-STALE in simWorldScenarios[]. kernel.ts failed with `does not export scenario`, and an
//    unlisted or failing verdict caused assessSimEvidence (called by src/judge-butler/body.ts) to refuse the cell with
//    `scene-red supervisors/RAIL-GRAPH-TRIGGER-CONDITION-STALE regression`.
// Q: Does reproducing the unexported-scenario pack shape fail in kernel.ts and does an unlisted verdict yield `scene-red` in
//    assessSimEvidence, does the shipped export + expect entry on main yield `pass` / `need: 'met'` (and pass the upstream
//    packScenesWithoutExpect guard), and does a genuine failure still trigger `scene-red` (sign check retained)?
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { assessSimEvidence } from '../../../kit/requirement-judge/sim-evidence.js';
import { judgeSimWorldScenario } from '../expect.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';
import { simWorldFailure, type SimWorldActual, type SimWorldEngine, type SimWorldExpectation, type SimWorldScenario, type SimWorldVerdict, type SimWorldVerdictRecord } from '../types.js';
import { simWorldScenarios as shippedRailScenarios } from './GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.js';

const WORLDS = resolve(import.meta.dir, '../../worlds');
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SHIPPED_PACK = join(WORLDS, 'packs/supervisors/GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.yaml');
const SHIPPED_EXPECT = join(WORLDS, 'expect/supervisors/GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.json');
const PROOF_EXPECT = join(WORLDS, 'expect/supervisors/judge-up-scene-red-0-4-24.json');
const TARGET_KEY = 'supervisors/RAIL-GRAPH-TRIGGER-CONDITION-STALE';
const TARGET_ID = 'RAIL-GRAPH-TRIGGER-CONDITION-STALE';
const PR_NUMBER = 52552;
const PR_HEAD = '672db07c041961e4e87d48da6d5b152acd35dff7';
const HEAD12 = PR_HEAD.slice(0, 12);
const ENGINES: readonly SimWorldEngine[] = ['legacy', 'graph'];
const SEEDS: readonly number[] = [1, 2, 3, 4, 5];

// This only validates local expect metadata; the landing train must separately read the PR body.
function hasProofOnlyReason(reason: unknown): boolean {
  const prefix = 'Changes: tests only — ';
  return typeof reason === 'string' && reason.startsWith(prefix) && reason.slice(prefix.length).trim().length > 0;
}

type SummaryRow = SimWorldVerdictRecord & { readonly dir: string; readonly wallMs: number };

function makeRows(
  expected: SimWorldExpectation | null,
  actual: SimWorldActual,
  verdict: SimWorldVerdict,
  observedReason: string | null,
): SummaryRow[] {
  return SEEDS.flatMap(seed =>
    ENGINES.map((engine): SummaryRow => ({
      world: 'supervisors',
      scenario: TARGET_ID,
      engine,
      seed,
      expected,
      actual,
      verdict,
      diffFirstLine: actual === 'pass' ? null : observedReason,
      observedReason,
      dir: `${TARGET_ID}@${engine}`,
      wallMs: 1,
    })),
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-SCENE-RED-0-4-24',
  title: 'Reproduce scene-red on RAIL-GRAPH-TRIGGER-CONDITION-STALE and verify upstream fix prevents recurrence',
  async run(ctx) {
    // 1. Reproduce pre-#52552 upstream defect: pack registers RAIL-GRAPH-TRIGGER-CONDITION-STALE against a module
    //    that exports simWorldScenarios[] without RAIL-GRAPH-TRIGGER-CONDITION-STALE.
    const reproRoot = join(ctx.universeRoot, `repro-${ctx.seed}`);
    mkdirSync(join(reproRoot, 'packs/supervisors'), { recursive: true });
    writeFileSync(
      join(reproRoot, 'packs/supervisors/GOAL-RAIL-GRAPH-NEVER-NOOP-PROOF.yaml'),
      [
        'schema: 1',
        'world: supervisors',
        'scenarios:',
        `  - id: ${TARGET_ID}`,
        '    module: src/ux-sim/sim-world/supervisors/JUDGE-UP-SCENE-RED-0-4-22.ts',
        '',
      ].join('\n'),
    );

    const redRun = await runSimWorldPackInProcess({
      world: 'supervisors',
      seed: ctx.seed,
      engine: 'both',
      only: TARGET_ID,
      runDir: join(reproRoot, 'run'),
      packRoot: reproRoot,
      expectFile: SHIPPED_EXPECT,
      expectBaseFile: null,
    });

    const allUnexported = redRun.rows.length === 2
      && redRun.rows.every(r => r.actual === 'infra-error' && r.verdict === 'infra-error' && (r.diffFirstLine ?? '').includes(`does not export scenario ${TARGET_ID}`));
    if (!allUnexported) {
      return simWorldFailure(JSON.stringify(redRun.rows), 'expected unexported scenario to fail with does not export scenario');
    }

    const assess = (scenarios: readonly SummaryRow[], suffix: string) =>
      assessSimEvidence(
        {
          cellId: TARGET_ID,
          criterion: `Run ${TARGET_KEY}`,
          e4Line: null,
          prs: [{ pr: PR_NUMBER, head: PR_HEAD, scenes: [TARGET_ID], files: null }],
          requiredScenes: [TARGET_KEY],
        },
        {
          summaries: [{
            runId: `${PR_NUMBER}-${HEAD12}-${suffix}`,
            summary: { scenarios },
          }],
          sourceAt: (_head, path) => {
            try { return readFileSync(join(REPO_ROOT, path), 'utf8'); } catch { return null; }
          },
        },
      );

    // Unlisted verdict on RAIL-GRAPH-TRIGGER-CONDITION-STALE reproduces scene-red in assessSimEvidence.
    const unlistedVerdict = judgeSimWorldScenario({
      expected: null,
      actual: 'pass',
      previouslyGreen: false,
      promote: false,
      redReason: null,
      observedReason: null,
    });
    const redAssessment = assess(makeRows(null, 'pass', unlistedVerdict, null), 'red');
    if (unlistedVerdict !== 'unlisted' || redAssessment.need !== 'missing' || !redAssessment.why.includes(`scene-red ${TARGET_KEY} regression`)) {
      return simWorldFailure(JSON.stringify({ unlistedVerdict, redAssessment }), 'expected assessSimEvidence to report scene-red regression');
    }

    // 2. Verify upstream fix on main: shipped pack + shipped module export + shipped expect entry are all present and green,
    //    and the upstream packScenesWithoutExpect guard passes on the shipped pack while catching omission.
    const packDoc = parse(readFileSync(SHIPPED_PACK, 'utf8')) as { scenarios?: Array<{ id?: string }> };
    const expectDoc = JSON.parse(readFileSync(SHIPPED_EXPECT, 'utf8')) as { entries?: Record<string, { expect?: string }> };
    const proofExpectDoc = JSON.parse(readFileSync(PROOF_EXPECT, 'utf8')) as { entries?: Record<string, { reason?: string }> };
    const proofReason = proofExpectDoc.entries?.['supervisors/JUDGE-UP-SCENE-RED-0-4-24']?.reason;
    const shippedExported = shippedRailScenarios.some(s => s.id === TARGET_ID);
    const shippedInPack = (packDoc.scenarios ?? []).some(s => s.id === TARGET_ID);
    const shippedExpectGreen = expectDoc.entries?.[TARGET_KEY]?.expect === 'green';
    const expectedKeys = expectedSceneKeys(join(WORLDS, 'expect'));
    const guardShipped = packScenesWithoutExpect([SHIPPED_PACK], expectedKeys);
    const guardMissing = packScenesWithoutExpect([SHIPPED_PACK], new Set([...expectedKeys].filter(k => k !== TARGET_KEY)));
    if (!shippedExported || !shippedInPack || !shippedExpectGreen || guardShipped.length !== 0 || guardMissing.length !== 1 || !guardMissing[0]!.startsWith(`${TARGET_KEY} `) || !hasProofOnlyReason(proofReason) || hasProofOnlyReason('Changes: tests only —  ') || hasProofOnlyReason(undefined)) {
      return simWorldFailure(
        JSON.stringify({ shippedExported, shippedInPack, shippedExpectGreen, guardShipped, guardMissing, proofReason }),
        'shipped RAIL-GRAPH-TRIGGER-CONDITION-STALE producer/pack/expect must be intact and proof-only changes must be explicit',
      );
    }

    const fixedVerdict = judgeSimWorldScenario({
      expected: 'green',
      actual: 'pass',
      previouslyGreen: false,
      promote: false,
      redReason: null,
      observedReason: null,
    });
    const greenAssessment = assess(makeRows('green', 'pass', fixedVerdict, null), 'green');
    const repeatAssessment = assess(makeRows('green', 'pass', fixedVerdict, null), 'green-repeat');
    if (fixedVerdict !== 'pass' || greenAssessment.need !== 'met' || repeatAssessment.need !== 'met') {
      return simWorldFailure(JSON.stringify({ fixedVerdict, greenAssessment, repeatAssessment }), 'expected fixed RAIL-GRAPH-TRIGGER-CONDITION-STALE to satisfy assessSimEvidence repeatedly');
    }

    // 3. Retain sign check (E1): a genuine failing run on the exported green-expected scene still fails as regression -> scene-red.
    const signCheckVerdict = judgeSimWorldScenario({
      expected: 'green',
      actual: 'fail',
      previouslyGreen: false,
      promote: false,
      redReason: null,
      observedReason: 'triggered condition stale',
    });
    const signCheckAssessment = assess(makeRows('green', 'fail', signCheckVerdict, 'triggered condition stale'), 'sign-check');
    if (signCheckVerdict !== 'regression' || signCheckAssessment.need !== 'missing' || !signCheckAssessment.why.includes(`scene-red ${TARGET_KEY} regression`)) {
      return simWorldFailure(
        JSON.stringify({ signCheckVerdict, signCheckAssessment }),
        'sign check must still refuse a failing run with scene-red regression',
      );
    }

    ctx.recorder.event('judge-up-scene-red-0-4-24', {
      reproVerdict: redRun.rows[0]?.verdict,
      reproWhy: redAssessment.why,
      shippedExported,
      guardMissing: guardMissing[0],
      greenNeed: greenAssessment.need,
      signCheckVerdict,
    });
    return { ok: true };
  },
}];
