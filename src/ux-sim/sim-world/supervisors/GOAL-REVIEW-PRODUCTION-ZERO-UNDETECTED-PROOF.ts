import { mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decide, draft } from '../../../kit/bottleneck-doctor/index.js';
import { cycle } from '../../../kit/bottleneck-doctor/cycle.js';
import type { SimWorldScenario } from '../types.js';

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
    ctx.recorder.event('review-production', evidence);
    if (healthy.kpi === 0 && healthy.kpiOk && empty.kpi === 0 && empty.kpiOk === false && again.breach === 'ongoing'
      && (withWait ? prior.kpi === 1 && prior.breach === 'new' && empty.breach === 'ongoing' : prior.kpiOk && empty.breach === 'new')
      && alertsAtOnset === 1 && droughtAlerts() === 1
      && rows.join() === 'pregate-supply-depleted' && candidate?.owner === 'GATE-DESK' && evidence.stale === null
      && unknown.kpiOk === null && greenOnly.breach === 'recovered' && resultOnly.kpiOk && restored.kpi === 0 && restored.kpiOk && evidence.after === 0) return { ok: true };
    return { ok: false, reason: 'Production breach or pregate prescription mismatch', diff: JSON.stringify(evidence) };
  },
}];
