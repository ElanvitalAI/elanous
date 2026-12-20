/** Runs the existing gate and review seams for verb-verify. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultSeams } from '../../../src/self-implement/seams.js';
import { streamLLM } from '../../../src/llm.js';
import { resolveRoleLlm } from '../../../src/user-config.js';
import { nativeBrain, plainGate, plainReview, plainWorkdir } from './plain-dir.js';

type Context = {
  graphId: string;
  runId: string;
  nodeId: string;
  input: Record<string, unknown>;
  outputs: Record<string, Record<string, unknown>>;
};

export function reviewOutcome(result: { reviewed: boolean; mustFix: readonly unknown[]; verdict?: string }): 'pass' | 'fail' | 'needs-human' {
  if (!result.reviewed || result.verdict === 'needs-human') return 'needs-human';
  return result.mustFix.length === 0 && (result.verdict === 'pass' || result.verdict === 'warn') ? 'pass' : 'fail';
}

function required(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`verb verify input missing: ${name}`);
  return value;
}

function context(): Context {
  const path = required(process.env.ELANOUS_GRAPH_CONTEXT, 'ELANOUS_GRAPH_CONTEXT');
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid verb verify context');
  const ctx = parsed as Partial<Context>;
  if (ctx.graphId !== 'verb-verify' || !ctx.input || !ctx.outputs || !ctx.runId || !ctx.nodeId)
    throw new Error('invalid verb verify context');
  if (process.env.ELANOUS_GRAPH_DRY_RUN === '1') throw new Error('dry run must use the side-effect-free recipe');
  return ctx as Context;
}

// The runner retains the last output per stage. A third identical rejection means
// two repairs have already been checked, including the second repair's chance to pass.
type StageOutput = Record<string, unknown>;

function reason(output: StageOutput): string {
  const fixes = output['must-fix'];
  return Array.isArray(fixes) && fixes.length
    ? JSON.stringify(fixes.map(item => JSON.stringify(item)).sort())
    : String(output['gate-log'] || output['review-summary'] || output.verdict || '').trim();
}

export function limitRework(output: StageOutput, previous?: StageOutput): StageOutput {
  if (output.outcome !== 'fail') return output;
  const repairs = previous?.outcome === 'fail' && reason(previous) === reason(output)
    ? Number(previous.repairs ?? 0) + 1 : 0;
  return { ...output, repairs, outcome: repairs >= 2 ? 'rework' : 'fail' };
}

async function run(): Promise<void> {
  const stage = process.argv[2];
  const ctx = context();
  const prepared = ctx.outputs.prepare ?? {};
  const emit = (output: StageOutput) => {
    process.stdout.write(`${JSON.stringify(limitRework(output, ctx.outputs[ctx.nodeId]))}\n`);
  };
  // HETERO-M1-VERB-PLAIN-DIR: a plain folder has no diff — gate = receiveHandoff (handoff@1 · sha256) · review = the native body
  // reading the handed-over copies (scripts/graph-units/verbs/plain-dir.ts). A worktree keeps the code path below untouched.
  if (plainWorkdir(ctx)) {
    if (stage !== 'gate' && stage !== 'review') throw new Error(`unknown verb verify stage: ${stage ?? '<missing>'}`);
    if (ctx.nodeId !== stage) throw new Error(`verb verify node mismatch: ${ctx.nodeId} / ${stage}`);
    const intent = required(prepared['review-intent'] ?? ctx.input.ask, 'review-intent');
    const out = stage === 'gate' ? plainGate(ctx) : await plainReview(ctx, intent, { brain: nativeBrain });
    const { root: _root, ...line } = out;
    emit(line);
    return;
  }
  const cwd = required(prepared.worktree ?? ctx.input.worktree, 'worktree');
  const seams = defaultSeams({
    repoRoot: resolve(cwd),
    elanousBinRoot: resolve(import.meta.dir, '../../..'),
    llmReview: async (prompt) => streamLLM([{ role: 'user', content: prompt }], () => {}, { model: resolveRoleLlm('review').model }),
  });

  if (stage === 'gate') {
    if (ctx.nodeId !== 'gate') throw new Error(`verb verify node mismatch: ${ctx.nodeId} / gate`);
    const result = await seams.gate(cwd, { runId: ctx.runId });
    emit({ outcome: result.passed ? 'pass' : 'fail', passed: result.passed,
      'gate-log': result.log ?? '' });
    return;
  }
  if (stage === 'review') {
    if (ctx.nodeId !== 'review') throw new Error(`verb verify node mismatch: ${ctx.nodeId} / review`);
    if (!seams.reviewDiff) throw new Error('verb verify review seam unavailable');
    const intent = required(prepared['review-intent'] ?? ctx.input.ask, 'review-intent');
    const result = await seams.reviewDiff(cwd, { runId: ctx.runId, goal: intent,
      gateEvidenceNote: typeof ctx.outputs.gate?.['gate-log'] === 'string' ? ctx.outputs.gate['gate-log'] : undefined });
    const outcome = reviewOutcome(result);
    emit({ outcome, verdict: result.verdict, reviewed: result.reviewed,
      ...(result.failureReason ? { 'failure-reason': result.failureReason } : {}),
      'must-fix': result.mustFix, 'review-summary': result.summary });
    return;
  }
  throw new Error(`unknown verb verify stage: ${stage ?? '<missing>'}`);
}

if (import.meta.main) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
