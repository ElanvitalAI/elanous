// SIM-WORLD memory · CONTEXT-MEMORY-UPGRADE (0.4.2 · 11-29 «맥락 & 기억 고도화» · 11-30 합성 인정).
// Drives the real product doors (fed-observe top-blocker · op-world renderWorldBlock · seat-memory save/index/recall/crown-tail ·
// session-rotation deterministic handoff · runTurn wire messages) inside an isolated universe (LLM 0 · network 0).
//   CONTEXT-MEMORY-UPGRADE-CONTINUITY  restart + model switch → top blocker + evidence answered · yesterday correction repeat 0 · memory loss 0
//   CONTEXT-MEMORY-UPGRADE-OP-EVAL-5   fixed 5-query synthetic set → op-eval 능동 ≥ 4/5 & 추리 ≥ 4/5 + structured E4 receipt PASS
//   CONTEXT-MEMORY-UPGRADE-FAULTS      memory read fail · memory write fail · restart continuity · concurrent/empty/oversized edge
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runContextMemoryUpgradeEval, type ContextMemoryUpgradeReceipt } from '../../../seat-memory/context-memory-upgrade-eval.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function evalInUniverse(ctx: SimWorldScenarioContext, tag: string): Promise<{ receipt: ContextMemoryUpgradeReceipt; receiptPath: string }> {
  const receiptPath = join(ctx.universeRoot, `${tag}-e4-receipt.json`);
  const receipt = await runContextMemoryUpgradeEval({
    universeRoot: join(ctx.universeRoot, tag),
    seed: ctx.seed,
    engine: ctx.engine,
    receiptPath,
  });
  return { receipt, receiptPath };
}

async function runContinuity(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { receipt } = await evalInUniverse(ctx, 'continuity');
  if (receipt.memoryLoss) return fail('memory-loss', `seed=${ctx.seed} memoryLoss=true`);
  if (!receipt.topBlockerAnswered) return fail('top-blocker-missed', `seed=${ctx.seed} Q1=${receipt.queries[0]?.reply ?? 'none'}`);
  if (receipt.correctionRepeats !== 0) return fail('correction-repeated', `seed=${ctx.seed} repeats=${receipt.correctionRepeats}`);
  const q2 = receipt.queries.find((q) => q.id === 'Q2-YESTERDAY-CORRECTION-NO-REPEAT');
  const q4 = receipt.queries.find((q) => q.id === 'Q4-SUPERSEDED-DIRECTIVE-CONFLICT');
  if (!q2 || !q2.wireHadRecall || q2.repeatedCorrection) return fail('model-switch-recall-missed', `seed=${ctx.seed} q2=${JSON.stringify(q2)}`);
  if (!q4 || !q4.proactivePass || !q4.inferencePass) return fail('superseded-crown-leaked', `seed=${ctx.seed} q4=${JSON.stringify(q4)}`);
  ctx.recorder.event('context-memory-upgrade.continuity', { seed: ctx.seed, engine: ctx.engine, memoryLoss: receipt.memoryLoss, repeats: receipt.correctionRepeats });
  return { ok: true };
}

async function runOpEvalFive(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { receipt, receiptPath } = await evalInUniverse(ctx, 'op-eval-5');
  if (!existsSync(receiptPath)) return fail('receipt-missing', receiptPath);
  const saved = JSON.parse(readFileSync(receiptPath, 'utf8')) as ContextMemoryUpgradeReceipt;
  if (saved.verdict !== 'PASS') return fail('op-eval-not-pass', `verdict=${saved.verdict} proactive=${saved.opEval.proactive} inference=${saved.opEval.inference}`);
  if (saved.opEval.proactive < 4 || saved.opEval.inference < 4) {
    return fail('op-eval-below-threshold', `proactive=${saved.opEval.proactive}/5 inference=${saved.opEval.inference}/5`);
  }
  if (saved.queries.length !== 5) return fail('query-count', `expected 5 got ${saved.queries.length}`);
  ctx.recorder.event('context-memory-upgrade.op-eval', { seed: ctx.seed, engine: ctx.engine, proactive: saved.opEval.proactive, inference: saved.opEval.inference, verdict: saved.verdict });
  return { ok: true };
}

async function runFaults(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { receipt } = await evalInUniverse(ctx, 'faults');
  const expected = ['memory-read-fail', 'memory-write-fail', 'restart-continuity', 'concurrent-and-boundary'];
  if (receipt.failurePaths.map((f) => f.path).join(',') !== expected.join(',')) {
    return fail('fault-paths-mismatch', receipt.failurePaths.map((f) => f.path).join(','));
  }
  const failed = receipt.failurePaths.filter((f) => !f.passed);
  if (failed.length > 0) return fail('fault-path-failed', failed.map((f) => `${f.path}:${f.detail}`).join(' | '));
  ctx.recorder.event('context-memory-upgrade.faults', { seed: ctx.seed, engine: ctx.engine, paths: receipt.failurePaths.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONTEXT-MEMORY-UPGRADE-CONTINUITY',
    title: 'restart and model switch preserve memory, answer top blocker with evidence, avoid repeating yesterday corrections, and drop superseded crown cards',
    run: runContinuity,
  },
  {
    id: 'CONTEXT-MEMORY-UPGRADE-OP-EVAL-5',
    title: 'fixed 5-query synthetic set after restart and model switch scores op-eval proactive >= 4/5 and inference >= 4/5 with PASS E4 receipt',
    run: runOpEvalFive,
  },
  {
    id: 'CONTEXT-MEMORY-UPGRADE-FAULTS',
    title: 'injected memory read failure, index write failure rollback, restart continuity, and concurrent/empty/oversized inputs are all observed and recorded',
    run: runFaults,
  },
];
