import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { loadStageCapacity, reviewReadings } from '../../../kit/stage-capacity/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

async function trial(change: 'normal' | 'expired' | 'head' | 'draft') {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-revalidate-'));
  try {
    const now = new Date('2026-12-18T12:00:00Z');
    let clock = +now;
    const card = loadCard('review-loop');
    const greenDir = join(stateRoot, 'green');
    const head = 'a'.repeat(40);
    const live = liveReviewLoopDeps({ stateRoot, card }, { greenDir, resolveRepo: () => ({ root: stateRoot, slug: null }) });
    const file = snapshotPath(stateRoot, { slug: null });
    mkdirSync(dirname(file), { recursive: true });
    const save = (fetchedAt: number, oid = head, isDraft = false) => writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt, prs: [{ number: 1, headRefOid: oid, isDraft, state: 'OPEN', body: '칸: GREEN-CELL-1', files: [] }] }));
    save(clock);
    writePregateReceipt(join(greenDir, `1-${head.slice(0, 12)}-sim`), { pr: 1, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
    const reviewer = reviewersOf(loadReviewMixPolicy())[0]!;
    let starts = 0;
    const deps: ReviewLoopDeps = {
      landRows: () => null, proactiveGreenWaits: live.proactiveGreenWaits, proactiveStillEligible: live.proactiveStillEligible, nowMs: () => clock,
      decide: pr => ({ pr, primary: reviewer, reviewer: null, order: [reviewer], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
      start: () => { starts++; return { ok: true, token: '1', pid: 1 }; },
      release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    return await withPolicies(card.policies, async () => {
      const ctx = { now, card } as BodyCtx;
      const obs = await body.observe(ctx) as Observation;
      const actions = body.plan(obs, ctx).filter(a => a.action === 'review');
      if (change === 'expired') clock += 20 * 60_000;
      if (change === 'head') save(clock, 'b'.repeat(40));
      if (change === 'draft') save(clock, head, true);
      for (const a of actions) await body.actions[a.action]!.run(a.target ?? '', { ...ctx, obs, by: 'test' });
      return { planned: actions.length, starts, requests: reviewReadings(stateRoot, +now, loadStageCapacity()).requestsPerHour ?? 0 };
    });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48136', title: 'Revalidate proactive GREEN at dispatch',
  async run() {
    const outcomes = await Promise.all((['normal', 'expired', 'head', 'draft'] as const).map(trial));
    const labels = ['normal', 'expired', 'head', 'draft'];
    const failures = outcomes.flatMap((v, i) => {
      const want = i === 0 ? 1 : 0;
      return v.planned === 1 && v.starts === want && v.requests === want ? [] : [`${labels[i]} expected planned=1 starts=${want} requests=${want}, observed planned=${v.planned} starts=${v.starts} requests=${v.requests}`];
    });
    return failures.length ? { ok: false, diff: ['C1', 'E1', 'U1'].map(id => `${id} ${failures.join('; ')}`).join('\u2028') } : { ok: true };
  },
}];
