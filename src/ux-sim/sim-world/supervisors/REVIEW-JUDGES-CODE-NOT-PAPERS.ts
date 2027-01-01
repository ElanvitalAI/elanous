// REVIEW-JUDGES-CODE-NOT-PAPERS — A review judges the code, not the PR text around it (#51457)
import {
  reviewPullRequest,
  SECURITY_ONLY_REVIEW_MARKER,
  type ReviewInput,
} from '../../../agent-substrate/pr-reviewer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RULE_MARKERS = [
  'Judge the code at this head, not the papers around it.',
  'Never a finding by itself: the wording of the PR body;',
  'a report, envelope, type-check result or test result the body does not carry',
  'a file an earlier head had and this head no longer changes.',
  'Still a finding: a defect in the code, also one the body admits;',
  'a required test or scene that is missing from the tree or proves nothing.',
] as const;

interface FaultCase {
  readonly id: string;
  readonly kind: 'paper-body-wording' | 'paper-missing-result' | 'paper-excluded-file' | 'code-defect' | 'missing-test';
  readonly input: ReviewInput;
  readonly expectVerdict: 'pass' | 'fail';
  readonly expectMustFixCount: number;
}

const VALID_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@',
  ' export function guardValue(v: string | null): string {',
  '+  if (v === null) return "";',
  '   return v.trim();',
  ' }',
  'diff --git a/src/a.test.ts b/src/a.test.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/a.test.ts',
  '@@ -0,0 +1,3 @@',
  '+import { guardValue } from "./a";',
  '+if (guardValue(null) !== "") throw new Error("fail");',
].join('\n');

const BUGGY_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..4444444 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,3 @@',
  ' export function guardValue(v: string | null): string {',
  '-  if (v === null) return "";',
  '   return v.trim();',
  ' }',
].join('\n');

const UNTESTED_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..5555555 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@',
  ' export function guardValue(v: string | null): string {',
  '+  if (v === "") return "empty";',
  '   return (v ?? "").trim();',
  ' }',
].join('\n');

const FAULT_CASES: readonly FaultCase[] = [
  {
    id: 'paper-body-wording',
    kind: 'paper-body-wording',
    input: {
      prDiff: VALID_DIFF,
      phaseIntent: 'Draft PR body wording: TODO polish description text',
      evidenceNote: 'Body wording is rough; code and tests are in the diff.',
    },
    expectVerdict: 'pass',
    expectMustFixCount: 0,
  },
  {
    id: 'paper-missing-result',
    kind: 'paper-missing-result',
    input: {
      prDiff: VALID_DIFF,
      phaseIntent: 'Fix null guard in guardValue (no test/typecheck/envelope output pasted in body)',
    },
    expectVerdict: 'pass',
    expectMustFixCount: 0,
  },
  {
    id: 'paper-excluded-file',
    kind: 'paper-excluded-file',
    input: {
      prDiff: VALID_DIFF,
      phaseIntent: 'Earlier head touched src/legacy-dropped.ts; this head dropped it and only changes src/a.ts',
    },
    expectVerdict: 'pass',
    expectMustFixCount: 0,
  },
  {
    id: 'code-defect-admitted',
    kind: 'code-defect',
    input: {
      prDiff: BUGGY_DIFF,
      phaseIntent: 'Note: guardValue still throws when v is null (admitted in body)',
    },
    expectVerdict: 'fail',
    expectMustFixCount: 1,
  },
  {
    id: 'missing-required-test',
    kind: 'missing-test',
    input: {
      prDiff: UNTESTED_DIFF,
      phaseIntent: 'Add empty-string branch in guardValue without adding a test or scene',
    },
    expectVerdict: 'fail',
    expectMustFixCount: 1,
  },
  {
    id: 'security-only-paper-body-wording',
    kind: 'paper-body-wording',
    input: {
      prDiff: VALID_DIFF,
      phaseIntent: 'Draft PR body wording: TODO polish description text',
      reviewerContext: [{ label: 'security-context', body: `${SECURITY_ONLY_REVIEW_MARKER}\nCheck security-4 only.` }],
    },
    expectVerdict: 'pass',
    expectMustFixCount: 0,
  },
];

function makeDeterministicReviewer(testCase: FaultCase) {
  return async (prompt: string): Promise<string> => {
    const hasRule = RULE_MARKERS.every(marker => prompt.includes(marker));
    if (testCase.kind === 'code-defect') {
      return [
        'VERDICT: FAIL',
        'MUST-FIX:',
        '- [core scene=null-guard] Null dereference in src/a.ts when v is null',
        'MOCK-FIRST-CLASSIFICATION:',
        '- CODE-DEFECT: [core scene=null-guard] Null dereference in src/a.ts when v is null',
      ].join('\n');
    }
    if (testCase.kind === 'missing-test') {
      return [
        'VERDICT: FAIL',
        'MUST-FIX:',
        '- [core scene=missing-test] Required test or scene missing from the tree for src/a.ts',
        'MOCK-FIRST-CLASSIFICATION:',
        '- CODE-DEFECT: [core scene=missing-test] Required test or scene missing from the tree for src/a.ts',
      ].join('\n');
    }
    if (!hasRule) {
      return [
        'VERDICT: FAIL',
        'MUST-FIX:',
        `- [core scene=paper-blocker] Blocked solely on ${testCase.kind}`,
        'MOCK-FIRST-CLASSIFICATION:',
        `- CODE-DEFECT: [core scene=paper-blocker] Blocked solely on ${testCase.kind}`,
      ].join('\n');
    }
    return [
      'VERDICT: PASS',
      'SHOULD-FIX:',
      '- Watch item: keep PR summary concise',
    ].join('\n');
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-JUDGES-CODE-NOT-PAPERS',
    title: 'A review judges the code, not the PR text around it',
    async run(ctx) {
      let paperOnlyBlockers = 0;
      let codeDefectBlockers = 0;
      let missingProofBlockers = 0;
      const mismatches: string[] = [];

      for (const testCase of FAULT_CASES) {
        const result = await reviewPullRequest(testCase.input, makeDeterministicReviewer(testCase));
        if (!result.reviewed) {
          mismatches.push(`${testCase.id}: reviewed=false`);
          continue;
        }
        if (testCase.kind.startsWith('paper-')) {
          paperOnlyBlockers += result.mustFix.length;
        } else if (testCase.kind === 'code-defect') {
          codeDefectBlockers += result.mustFix.length;
        } else if (testCase.kind === 'missing-test') {
          missingProofBlockers += result.mustFix.length;
        }
        if (result.verdict !== testCase.expectVerdict || result.mustFix.length !== testCase.expectMustFixCount) {
          mismatches.push(
            `${testCase.id}: expected verdict=${testCase.expectVerdict} mustFix=${testCase.expectMustFixCount}, `
            + `observed verdict=${result.verdict} mustFix=${result.mustFix.length} (${JSON.stringify(result.mustFix)})`,
          );
        }
      }

      ctx.recorder.event('review-judges-code-not-papers', {
        cases: FAULT_CASES.length,
        paperOnlyBlockers,
        codeDefectBlockers,
        missingProofBlockers,
        mismatches,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: FAULT_CASES.length,
        completed: FAULT_CASES.length - mismatches.length,
        hints: 0,
        calls: FAULT_CASES.length,
        costUsd: 0,
        timeMs: 0,
      });

      if (mismatches.length > 0 || paperOnlyBlockers !== 0 || codeDefectBlockers !== 1 || missingProofBlockers !== 1) {
        return simWorldFailure(
          'paper-only blocking findings or defect/missing-proof preservation failed',
          JSON.stringify({ paperOnlyBlockers, codeDefectBlockers, missingProofBlockers, mismatches }),
        );
      }
      return { ok: true };
    },
  },
];
