import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand } from '../../../land-graph/land-graph.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BD-SEES-LAND-DECIDE-DEFERRAL-PROOF',
  title: 'Two distinct deferred land ticks outrank review, one or unmeasured does not',
  async run({ universeRoot: root, recorder }) {
    const config = loadDoctor();
    const now = Date.parse('2026-12-17T08:20:00+09:00');
    const review = join(root, 'loop-agents', 'review-loop');
    mkdirSync(review, { recursive: true });
    const read = async (at: number, gap: number) => {
      writeFileSync(join(review, 'last-tick.json'), JSON.stringify({ at: new Date(at - gap * MINUTE) }));
      // One review waits: a late review tick only counts while there is something to review.
      writeFileSync(join(review, 'review-loop.json'), JSON.stringify({ kpi: { at: new Date(at), split: { supply: 1, blocked: 0, supplySince: [] } } }));
      const facts = await observe(root, at, config, { idle: async () => ({ idleWithWork: [], stalledHolders: [] }),
        jobKindZeroSuccess: async () => [], env: {} });
      const rx = diagnoseBottleneck(facts, config).prescription;
      const m = facts.metrics;
      return { metric: rx?.metric, priority: rx?.mail_priority, reason: rx?.cause_reason, stall: m.train_stall_min, stage: rx?.stage, owner: rx?.owner, cause: rx?.cause_key, review: m.review_tick_health,
        deferred: m.land_deferred_decides, ms: m.land_decide_ms, limit: m.land_decide_limit_sec, budget: m.land_decide_budget };
    };
    // 08:20 audit. One expensive receipt consumes the budget before the remaining 37 PRs.
    const prs = Array.from({ length: 38 }, (_, i) => ({ number: 40001 + i, head: String(i).padStart(40, 'a'),
      base: 'main', state: 'OPEN' as const, draft: false, title: 'change', author: 'OP', files: ['src/change.ts'] }));
    const tick = async (at: number, cost: number | null, broken = false) => {
      let clock = 0, breaks = 1;
      await tickLand({ stateRoot: root, mode: 'live', slots: 0, now: () => new Date(at), clock: () => clock,
        decideBudgetSec: 180, ...(broken ? { landedReadStats: () => { if (breaks-- > 0) throw new Error('fixture: the tick broke'); return {}; } } : {}), listPrs: async () => {
          if (cost === null) throw new Error('fixture: listing unavailable');
          return prs;
        }, prNow: async n => prs.find(p => p.number === n) ?? null,
        receipt: () => { clock += cost ?? 0; return null; }, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }),
        security: () => [], land: async () => { throw new Error('unexpected land'); }, post() {}, record() {} });
    };
    const first = now - 5 * MINUTE;
    const missing = await read(first, 15.5);
    await tick(first, 242383);
    const single = await read(first, 15.5);
    const reread = await read(first, 15.5);
    await tick(now, 242383);
    const healthy = await read(now, 8);
    const competing = await read(now, 15.5);
    const stale = await read(now + (config.policy.max_fact_age_min + 1) * MINUTE, 15.5);
    const later = now + (config.policy.max_fact_age_min + 2) * MINUTE;
    await tick(later, 242383);
    const restarted = await read(later, 15.5);
    await tick(later + MINUTE, null);
    const skipped = await read(later + MINUTE, 15.5);
    await tick(later + 2 * MINUTE, 242383);
    const resumed = await read(later + 2 * MINUTE, 15.5);
    await tick(later + 3 * MINUTE, 0);
    const clear = await read(later + 3 * MINUTE, 15.5);
    // A tick that broke in the middle keeps the numbers of the tick before it: deferral, failure, deferral is not two in a row.
    const start = later + 10 * MINUTE;
    await tick(start, 242383);
    await tick(start + MINUTE, 242383, true);
    const failed = await read(start + MINUTE, 15.5);
    await tick(start + 2 * MINUTE, 242383);
    const afterFailure = await read(start + 2 * MINUTE, 15.5);
    // Cars wait and nothing landed for longer than the limit, and two ticks in a row deferred: the P0 stall stays the prescription.
    await tick(start + 3 * MINUTE, 242383);
    const trainLedger = join(root, 'land-graph', 'train.jsonl'), queue = join(root, 'land-graph', 'train', 'hq-lane.queue');
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    const limit = config.policy.checks.train_stall_min!.max!;
    const train = async (landedAgo: number) => {
      writeFileSync(queue, '45159|p0 head=0574c39f0fe7 receipt=45159-0574c39f0fe7-sim\n');
      writeFileSync(trainLedger, `${JSON.stringify({ at: new Date(start + 3 * MINUTE - landedAgo * MINUTE).toISOString(), event: 'train.landed', run: 'r1', train: 1, pr: 44001 })}\n`);
      try { return await read(start + 3 * MINUTE, 8); } finally { rmSync(queue); rmSync(trainLedger); }
    };
    const both = await train(limit + 20), moving = await train(limit - 20);
    const actual = { failed, afterFailure, both, moving, missing, single, reread, healthy, competing, stale, restarted, skipped, resumed, clear };
    recorder.event('land-decide-budget', actual);
    const ok = [missing, stale, skipped, failed].every(x => x.deferred === null && x.budget === null && x.metric === 'review_tick_health')
      && [single, reread, restarted, resumed, afterFailure].every(x => x.deferred === 37 && x.budget === 1 && x.metric === 'review_tick_health')
      && healthy.review === 0 && competing.review === 1
      && [healthy, competing].every(x => x.stage === 'land' && x.owner === 'TRAIN-MANAGER' && x.cause === 'land decide budget'
        && x.deferred === 37 && x.ms === 242383 && x.limit === 180 && x.metric === 'land_decide_budget')
      && both.budget === 2 && both.stall === limit + 20 && both.metric === 'train_stall_min' && both.cause === 'train-stall' && both.owner === 'TRAIN-MANAGER'
      && both.priority === config.policy.checks.train_stall_min!.mail_priority && !!both.reason?.includes('land_deferred_decides=37')
      && moving.budget === 2 && moving.metric === 'land_decide_budget'
      && clear.deferred === 0 && clear.metric === 'review_tick_health';
    return ok ? { ok: true } : { ok: false, reason: 'land decide budget selection or measurement mismatch', diff: JSON.stringify(actual) };
  },
}];
