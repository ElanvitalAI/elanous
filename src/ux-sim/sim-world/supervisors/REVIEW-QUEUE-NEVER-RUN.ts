import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { fileReviewLedgerStore, projectReviewLedger, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { liveReviewerKeys, decideReviewer, loadReviewMixPolicy, type ReviewDecision } from '../../../kit/review-mix/index.js';
import { trainRequestWaits } from '../../../kit/review-loop/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const prScenario: SimWorldScenario = {
  id: 'REVIEW-QUEUE-NEVER-RUN',
  title: 'Train request waits with a reason and retries after result read or ledger lock failure',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'review-queue-edge-'));
    try {
      const stateRoot = join(root, 'state');
      const card = loadCard('review-loop');
      const at = new Date('2027-01-04T01:00:00Z');
      const pr = 54123, head = 'a'.repeat(40);
      const io = liveReviewIo(stateRoot);
      if (!io) return simWorldFailure('review policy unavailable');
      const ask = requestReview(io, { pr, head, actor: 'LAND-TRAIN', via: 'land-train' }, at);
      if (!ask.ok) return simWorldFailure(`cannot seed request: ${ask.reason}`);
      let unreadable = true, starts = 0;
      const reviewer = liveReviewerKeys()[0];
      if (!reviewer) return simWorldFailure('no configured reviewer');
      const decision: ReviewDecision = { pr, primary: reviewer, reviewer: null, order: [reviewer], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' };
      const deps: ReviewLoopDeps = {
        landRows: () => [],
        trainRequests: (now, age) => {
          const read = io.store.read();
          if (!read.ok) throw new Error(read.error);
          return trainRequestWaits(projectReviewLedger(read.rows), now, age);
        },
        decide: () => decision, freeSlots: () => 1,
        result: () => { if (unreadable) throw new Error('synthetic result read failure'); return null; },
        alive: () => false, logTail: () => '', start: () => { starts++; return { ok: true, token: 'synthetic', pid: 123 }; },
        release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
      };
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    const tick = (time: Date) => withPolicies(card.policies, async () => {
      const c = { now: time, card } as BodyCtx;
      const obs = await body.observe(c) as Observation;
      const plan = body.plan(obs, c);
      const lines: string[] = [];
      for (const action of plan) lines.push((await body.actions[action.action]!.run(action.target ?? '', { ...c, obs, by: 'test' })).line);
      return { obs, plan, lines };
    });
    const state = () => {
      const read = fileReviewLedgerStore(stateRoot).read();
      if (!read.ok) throw new Error(read.error);
      return projectReviewLedger(read.rows).entries.get(`${pr}@${head}`)?.state;
    };
    const first = await tick(at);
    if (starts !== 0 || state() !== 'requested' || !first.obs.facts.some(f => f.includes('synthetic result read failure')))
      return { ok: false, diff: `unreadable result was not held: ${JSON.stringify(first)}` };
    const repeated = await tick(at);
    if (starts !== 0 || state() !== 'requested' || !repeated.obs.facts.some(f => f.includes('synthetic result read failure')))
      return { ok: false, diff: `repeated unreadable result was not held: ${JSON.stringify(repeated)}` };
    unreadable = false;
    const lock = join(stateRoot, 'stage-ledger', 'review.lock');
    mkdirSync(join(stateRoot, 'stage-ledger'), { recursive: true });
    writeFileSync(lock, String(process.pid));
    let blocked: Awaited<ReturnType<typeof tick>>;
    try { blocked = await tick(new Date(at.getTime() + 60_000)); }
    finally { rmSync(lock, { force: true }); }
    if (starts !== 0 || state() !== 'requested' || !blocked.obs.facts.some(f => f.includes('리뷰 큐 등록 실패')))
      return { ok: false, diff: `ledger lock did not hold request: ${JSON.stringify(blocked)}` };
    const recovered = await tick(new Date(at.getTime() + 120_000));
    if (Number(starts) !== 1 || state() !== 'running') return { ok: false, diff: `next tick did not retry: ${JSON.stringify(recovered)} state=${state()} starts=${starts}` };
      ctx.recorder?.event('review-queue-never-run.edge', { readFailure: 'waiting', ledgerLock: 'waiting', recovered: 'running' });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
};

export async function exerciseReviewQueue(ctx: SimWorldScenarioContext, source: 'train' | 'land') {
    if (source === 'train') {
      const first = await prScenario.run(ctx);
      if (!first.ok) return first;
    }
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
      if (source === 'train') {
        const ask = requestReview(io, { pr, head, actor: 'LAND-TRAIN', via: 'land-train' }, now);
        if (!ask.ok) return simWorldFailure(`request failed: ${ask.reason}`);
      }
      let starts = 0;
      const deps: ReviewLoopDeps = {
        landRows: () => source === 'land' ? [{ at: now.toISOString(), pr, head, event: 'decision', cls: 'review-required' }] : [],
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
      for (let attempt = 1; attempt <= 2; attempt++) {
        const locked = await tick();
        if (starts || state() !== 'requested' || !locked.facts.includes('리뷰 큐 등록 실패'))
          return simWorldFailure(`locked ledger attempt ${attempt}: starts=${starts}, state=${state()}, facts=${locked.facts}, lines=${locked.lines}`);
      }
      rmSync(lock);
      await tick();
      if (starts !== 1 || state() !== 'running') return simWorldFailure(`retry: starts=${starts}, state=${state()}`);
      return { ok: true as const };
    } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-QUEUE-NEVER-RUN',
  title: 'Both review queue failure paths wait and retry',
  run(ctx) { return exerciseReviewQueue(ctx, 'train'); },
}, {
  id: 'REBUILD-PR-59316-PROOF',
  title: 'Train requests remain pending on ledger failures and retry',
  run(ctx) { return simWorldScenarios[0]!.run(ctx); },
}];
