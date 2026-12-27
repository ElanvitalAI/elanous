import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { trainRequestWaits } from '../../../kit/review-loop/index.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { projectReviewLedger, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-QUEUE-NEVER-RUN',
  title: 'Unreadable review results and locked ledger leave the train request waiting',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'review-queue-'));
    try {
      const card = loadCard('review-loop');
      const stateRoot = join(root, 'state');
      const results = join(root, 'results');
      mkdirSync(results, { recursive: true });
      const now = new Date('2027-01-04T01:00:00Z');
      const pr = 51041; const head = 'a'.repeat(40);
      const io = liveReviewIo(stateRoot);
      if (!io) return simWorldFailure('review stage policy unavailable');
      const ask = requestReview(io, { pr, head, actor: 'LAND-TRAIN', via: 'land-train' }, now);
      if (!ask.ok) return simWorldFailure(`request failed: ${ask.reason}`);
      let starts = 0;
      const deps: ReviewLoopDeps = {
        landRows: () => [],
        trainRequests: (at, age) => {
          const read = io.store.read();
          if (!read.ok) throw new Error(read.error);
          return trainRequestWaits(projectReviewLedger(read.rows), at, age);
        },
        decide: n => decideReviewer({ pr: n, policy: loadReviewMixPolicy(), signals: null }),
        freeSlots: () => 1,
        result: (n, h) => readReviewResultView(results, n, h),
        alive: () => false, logTail: () => '',
        start: () => { starts++; return { ok: true, token: 'sim-slot', pid: 12345 }; },
        release: () => {}, heartbeat: () => {}, stop: () => true,
        writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot, card }, deps);
      const tick = () => withPolicies(card.policies, async () => {
        const c = { now, card } as unknown as BodyCtx;
        const obs = await body.observe(c) as Observation;
        const planned = body.plan(obs, c);
        const lines: string[] = [];
        for (const p of planned) lines.push((await body.actions[p.action]!.run(p.target ?? '', { ...c, obs, by: 'sim' })).line);
        return { facts: obs.facts.join(' '), lines: lines.join(' ') };
      });
      const state = () => {
        const r = io.store.read();
        return r.ok ? projectReviewLedger(r.rows).entries.get(`${pr}@${head}`)?.state : 'unreadable';
      };
      const file = join(results, `pr-${pr}-${head.slice(0, 12)}.json`);
      writeFileSync(file, '{broken');
      const unreadable = await tick();
      if (starts || state() !== 'requested' || !unreadable.facts.includes('리뷰 결과 읽기 실패'))
        return simWorldFailure(`unreadable result: starts=${starts}, state=${state()}, facts=${unreadable.facts}`);
      rmSync(file);
      const lock = join(stateRoot, 'stage-ledger', 'review.lock');
      writeFileSync(lock, String(process.pid));
      const locked = await tick();
      rmSync(lock);
      if (starts || state() !== 'requested' || !locked.lines.includes('리뷰 원장 잠금 실패'))
        return simWorldFailure(`locked ledger: starts=${starts}, state=${state()}, lines=${locked.lines}`);
      await tick();
      if (starts !== 1 || state() !== 'running') return simWorldFailure(`retry: starts=${starts}, state=${state()}`);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
