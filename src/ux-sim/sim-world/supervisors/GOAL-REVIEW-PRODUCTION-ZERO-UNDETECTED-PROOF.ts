import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decide, draft } from '../../../kit/bottleneck-doctor/index.js';
import { cycle } from '../../../kit/bottleneck-doctor/cycle.js';
import type { SimWorldScenario } from '../types.js';

export function isAblationRed(output: string, exit: number | null): boolean {
  if (exit !== 0) return false;
  try {
    const result: unknown = JSON.parse(output);
    return typeof result === 'object' && result !== null && 'ok' in result && result.ok === false;
  } catch {
    return false;
  }
}

// A red child is proof only when it lost the specific production-zero breach,
// not when an unrelated part of the scene happened to fail.
export function isProductionAblationRed(output: string, exit: number | null): boolean {
  if (!isAblationRed(output, exit)) return false;
  try {
    const result = JSON.parse(output);
    const evidence = JSON.parse(result.diff);
    return evidence.healthy === true && evidence.waiting === 0 && evidence.ok === true
      && evidence.breach === null && evidence.alertsAtOnset === 0;
  } catch {
    return false;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF',
  title: 'An empty review queue breaches when pregate and review output both stop',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'review-production', String(ctx.seed));
    const greenDir = join(stateRoot, 'PREGATE-GREEN');
    const resultsDir = join(stateRoot, 'review-results');
    for (const dir of [greenDir, resultsDir, join(stateRoot, 'land-graph')]) mkdirSync(dir, { recursive: true });
    const ledger = join(stateRoot, 'land-graph', 'ledger.jsonl');
    writeFileSync(ledger, '');
    const card = loadCard('review-loop');
    const env = { card, stateRoot };
    const live = liveReviewLoopDeps(env, { greenDir, resultsDir, slotRoot: join(stateRoot, 'slots') });
    const authorLookups: number[] = [];
    const body = createReviewLoopBody(env, { ...live, hostRoom: () => null, currentHeads: () => null,
      // This proof observes local production receipts, not live post-land repair services.
      repairLanded: undefined,
      // Synthetic heads have no checkout or GitHub metadata. Keep the waiting PR held.
      identityKey: () => null,
      authorFamilies(pr) { authorLookups.push(pr); return null; },
      judgeRequests: () => [], trainRequests: () => [],
      p0GreenWaits: () => [], proactiveGreenWaits: () => [], landQueueP0: () => new Set(), freeSlots: () => 0 });
    const lines: string[] = [];
    const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
    const tick = (at: number) => tickAgent(card, body, { memory, beat() {}, post: () => null, llm: null,
      speak: line => { lines.push(line); } }, new Date(at));
    const t = Date.UTC(2026, 11, 20, 6, ctx.seed);
    const pr = 100 + ctx.seed;
    const head = 'a'.repeat(40);
    const key = `${pr}-${head.slice(0, 12)}`;
    const receipt = join(greenDir, key + '-light');
    writePregateReceipt(receipt, { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const result = join(resultsDir, `pr-${key}.json`);
    writeFileSync(result, JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: head }));
    const stamp = (file: string, at: number) => utimesSync(file, new Date(at), new Date(at));
    const green = join(receipt, 'receipt.json');
    stamp(green, t);
    stamp(result, t);
    const minute = 60_000;
    const healthy = await tick(t + 28 * minute);
    // Keep the direct healthy → drought path and exercise an already open waiting breach.
    const withWait = ctx.seed !== 1;
    if (withWait) writeFileSync(ledger, JSON.stringify({ at: new Date(t).toISOString(),
      pr: pr + 1, head, event: 'decision', cls: 'review-required' }) + '\n');
    const prior = await tick(t + 29 * minute);
    writeFileSync(ledger, '');
    const now = t + 30 * minute;
    // Seed 1 retains expired files at the exact cutoff. Other seeds leave both inputs empty.
    const parkedReceipt = join(stateRoot, 'old-receipt');
    const parkedResult = join(stateRoot, 'old-result.json');
    if (withWait) {
      renameSync(receipt, parkedReceipt);
      renameSync(result, parkedResult);
    }
    const empty = await tick(now);
    const droughtAlerts = () => lines.filter(line => line.includes('Review production zero · pregate supply depleted · 0 results/h and 0 GREEN receipts/h over 30 min')).length;
    const alertsAtOnset = droughtAlerts();
    const again = await tick(now + minute);
    const config = loadDoctor();
    const { policy, risk, targets, owners } = config;
    const factsAt = (at: number) => observe(stateRoot, at, config, { idle: async () => null,
      jobKindZeroSuccess: async () => [], greenOutsideQueue: async () => 0, env: { NODE_ENV: 'test', LAND_TRAIN_QUEUE: join(stateRoot, 'queue') } });
    const facts = await factsAt(now + minute);
    const candidate = decide(facts, policy, risk, targets, owners).candidates[0];
    const rows: string[] = [];
    cycle(stateRoot, facts, candidate, draft(candidate, facts.at, policy), policy, {
      prescribe(row) { rows.push(row.cause_key); }, notice() {}, settle() {},
    });
    const stale = await factsAt(now + (policy.max_fact_age_min + 2) * minute);
    if (withWait) {
      renameSync(parkedReceipt, receipt);
      renameSync(parkedResult, result);
    }
    stamp(green, now + 2 * minute);
    renameSync(resultsDir, resultsDir + '-unavailable');
    const unknown = await tick(now + 2 * minute);
    renameSync(resultsDir + '-unavailable', resultsDir);
    const greenOnly = await tick(now + 3 * minute);
    stamp(result, now + 33 * minute);
    const resultOnly = await tick(now + 33 * minute);
    stamp(green, now + 34 * minute);
    const restored = await tick(now + 34 * minute);
    const after = await factsAt(now + 34 * minute);
    const evidence = { authorLookups, healthy: healthy.kpiOk, prior: prior.breach, priorWaiting: prior.kpi, alertsAtOnset, waiting: empty.kpi, ok: empty.kpiOk, breach: empty.breach,
      repeated: again.breach, lines, rows, owner: candidate?.owner, stale: stale.metrics.review_production_zero,
      unknown: unknown.kpiOk, greenOnly: greenOnly.breach, resultOnly: resultOnly.kpiOk, restored: restored.kpiOk, after: after.metrics.review_production_zero };
    const productChecks = healthy.kpi === 0 && healthy.kpiOk && empty.kpi === 0 && empty.kpiOk === false && again.breach === 'ongoing'
      && (withWait ? prior.kpi === 1 && prior.breach === 'new' && empty.breach === 'ongoing' : prior.kpiOk && empty.breach === 'new')
      && alertsAtOnset === 1 && droughtAlerts() === 1
      && rows.join() === 'pregate-supply-depleted' && candidate?.owner === 'GATE-DESK' && evidence.stale === null
      && unknown.kpiOk === null && greenOnly.breach === 'recovered' && resultOnly.kpiOk && restored.kpi === 0 && restored.kpiOk && evidence.after === 0;
    let ablation: unknown = 'skipped in ablation child';
    if (!process.env.REVIEW_PROOF_ABLATION_CHILD && productChecks && ctx.seed === 1) {
      const repo = resolve(import.meta.dir, '../../../..');
      const productPath = join(repo, 'src/loop-agent/v3/review-loop-kind.ts');
      const source = readFileSync(productPath, 'utf8');
      const keptPromise = "const breach = production?.review_production_zero\n      ? `Review production zero · pregate supply depleted · 0 results/h and 0 GREEN receipts/h over ${minutes} min` : undefined;";
      const ablated = source.replace(keptPromise, 'const breach = undefined;');
      if (ablated === source) {
        ablation = { expected: 'the shipped production-zero breach line', observed: 'ablation anchor was not found' };
      } else {
        const runner = join(ctx.universeRoot, 'review-production-ablation-runner.ts');
        writeFileSync(runner, `import { mkdtempSync, rmSync } from 'node:fs';
import { plugin } from 'bun';
plugin({ name: 'isolated-review-ablation', setup(build) {
  build.onLoad({ filter: /review-loop-kind\\.ts$/ }, () => ({ contents: ${JSON.stringify(ablated)}, loader: 'ts' }));
} });
const { simWorldScenarios } = await import(${JSON.stringify(resolve(import.meta.dir, 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.ts'))});
const universeRoot = mkdtempSync(${JSON.stringify(join(ctx.universeRoot, 'review-production-ablation-child-'))});
try {
  const result = await simWorldScenarios[0].run({ seed: 1, universeRoot, recorder: { event() {}, step() {}, seam() {} } });
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 1 : 0;
} finally { rmSync(universeRoot, { recursive: true, force: true }); }
`);
        const child = spawnSync(process.execPath, ['run', runner], {
          cwd: repo, env: { ...process.env, REVIEW_PROOF_ABLATION_CHILD: '1' }, encoding: 'utf8', timeout: 120_000 });
        ablation = { expected: 'ablated product is red', observed: child.stdout.trim(), stderr: child.stderr.trim(), exit: child.status,
          expectedLine: 'Review production zero breach', observedLine: 'no breach / healthy empty queue' };
      }
    }
    const fullEvidence = { ...evidence, productChecks, ablation };
    ctx.recorder.event('review-production', fullEvidence);
    const ablatedRed = typeof ablation === 'object' && ablation !== null && 'observed' in ablation && 'exit' in ablation
      && (typeof ablation.exit === 'number' || ablation.exit === null) && typeof ablation.observed === 'string'
      && isProductionAblationRed(ablation.observed, ablation.exit);
    if (productChecks && (ctx.seed !== 1 || ablatedRed)) return { ok: true };
    return { ok: false, reason: 'expected production breach and ablated-product red; observed mismatch', diff: JSON.stringify(fullEvidence) };
  },
}];
