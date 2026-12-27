// GOAL-MAIN-TYPES-76936FF3450D-PROOF — Self-review delta assessment keeps its typed failure branch
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { assessDeltaReview, type SavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import { type ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = `${import.meta.dir}/../../../..`;
const testFile = 'src/agent-substrate/self-review-cli.test.ts';
const oldNarrowing = 'if (!result.valid) throw new Error(result.reason);';
const oldCarriedNarrowing = 'if (!carried.valid) throw new Error(carried.reason);';

function typecheckTestFile(): string[] {
  const config = ts.readConfigFile(`${repo}/tsconfig.json`, ts.sys.readFile);
  if (config.error) return ['TSConfig could not be read'];
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
  if (parsed.errors.length !== 0) return ['TSConfig could not be parsed'];
  const filePath = `${repo}/${testFile}`;
  const program = ts.createProgram([filePath], {
    ...parsed.options,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
  });
  const source = program.getSourceFile(filePath);
  if (!source) return [`${testFile}: source could not be read`];
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(diagnostic =>
    `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-76936FF3450D-PROOF',
  title: 'Self-review delta assessment keeps its typed failure branch',
  async run(ctx) {
    const source = readFileSync(`${repo}/${testFile}`, 'utf8');
    const oldNarrowingCount = source.split(oldNarrowing).length - 1;
    const oldCarriedNarrowingCount = source.split(oldCarriedNarrowing).length - 1;
    ctx.recorder.event('main-types.typed-narrowing', { file: testFile, oldNarrowingCount, oldCarriedNarrowingCount });
    if (oldNarrowingCount !== 0 || oldCarriedNarrowingCount !== 0) return simWorldFailure(
      `C1: stale negated narrowing remains in ${testFile}: result=${oldNarrowingCount}, carried=${oldCarriedNarrowingCount}.`,
    );

    const diagnostics = typecheckTestFile();
    ctx.recorder.event('main-types.test-file-typecheck', { file: testFile, diagnostics });
    if (diagnostics.length !== 0) return simWorldFailure(
      `C1: expected zero diagnostics for ${testFile}, observed ${diagnostics.join('; ')}`,
    );

    const previous: SavedReviewForDelta = {
      file: `${ctx.universeRoot}/main-types-76936ff3450d.fixture`,
      headCommit: 'b'.repeat(40),
      mustFix: ['the prior finding'],
      reviewInputChars: 1,
      reviewDurationMs: 1,
      result: {},
    };
    const review: ReviewResult = {
      verdict: 'fail',
      reviewed: true,
      mustFix: [],
      shouldFix: [],
      requirements: ['DELTA-FINDING 1: FIXED'],
    };
    const assessment = assessDeltaReview(review, previous);
    ctx.recorder.event('main-types.delta-assessment', {
      valid: assessment.valid,
      mustFixCount: assessment.valid ? assessment.mustFix.length : null,
    });
    if (assessment.valid !== true) return simWorldFailure(
      `C1: expected literal valid=true for a fixed delta finding, observed ${JSON.stringify(assessment)}.`,
    );
    if (assessment.mustFix.length !== 0) return simWorldFailure(
      `C1: expected literal mustFix length 0 after FIXED, observed ${assessment.mustFix.length}.`,
    );
    return { ok: true };
  },
}];
