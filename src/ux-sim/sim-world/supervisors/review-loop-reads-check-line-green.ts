import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldScenario } from '../types.js';

const CURRENT = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const STALE_CURRENT = 'c'.repeat(40);
const STALE_OLD = 'd'.repeat(40);

/** Drive discovery and the real review body, not a separate review command. */
export async function exerciseCheckLineGreen(stateRoot: string, currentReceipt = true) {
  const now = new Date('2026-12-18T12:00:00Z');
  const card = loadCard('review-loop');
  const greenDir = join(stateRoot, 'green');
  const live = liveReviewLoopDeps({ stateRoot, card }, { greenDir, resolveRepo: () => ({ root: stateRoot, slug: null }) });
  const file = snapshotPath(stateRoot, { slug: null });
  mkdirSync(dirname(file), { recursive: true });
  const prs = [
    { number: 51721, headRefOid: CURRENT, isDraft: false, state: 'OPEN', body: '칸: POST-LAND-CORE-51721', files: [] },
    { number: 51722, headRefOid: STALE_CURRENT, isDraft: false, state: 'OPEN', body: '칸: STALE-HEAD', files: [] },
  ];
  writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: now.getTime(), prs }));
  const receipt = (pr: number, head: string) => writePregateReceipt(join(greenDir, `${pr}-${head.slice(0, 12)}-sim`), { pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' });
  receipt(51721, currentReceipt ? CURRENT : OLD);
  receipt(51722, STALE_OLD);
  const waits = live.proactiveGreenWaits!(now.getTime()).map(w => ({ pr: w.pr, head: w.head }));
  const started: { pr: number; head: string }[] = [];
  const reviewer = reviewersOf(loadReviewMixPolicy())[0]!;
  const deps: ReviewLoopDeps = {
    landRows: () => null, proactiveGreenWaits: live.proactiveGreenWaits,
    decide: pr => ({ pr, primary: reviewer, reviewer: null, order: [reviewer], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
    start: (pr, head) => { started.push({ pr, head }); return { ok: true, token: String(pr), pid: pr }; },
    release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
  };
  const body = createReviewLoopBody({ stateRoot, card }, deps);
  const planned = await withPolicies(card.policies, async () => {
    const ctx = { now, card } as BodyCtx;
    const obs = await body.observe(ctx) as Observation;
    const actions = body.plan(obs, ctx);
    for (const action of actions) await body.actions[action.action]!.run(action.target ?? '', { ...ctx, obs, by: 'test' });
    return actions.filter(a => a.action === 'review').length;
  });
  return { waits, planned, started };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-READS-CHECK-LINE-GREEN',
  title: 'Review loop reads a measured green for the current head',
  async run(ctx) {
    const result = await exerciseCheckLineGreen(ctx.universeRoot);
    ctx.recorder.event('review-green-discovery', result);
    const expected = [{ pr: 51721, head: CURRENT }];
    if (JSON.stringify(result.waits) !== JSON.stringify(expected) || result.planned !== 1 || JSON.stringify(result.started) !== JSON.stringify(expected))
      return { ok: false, reason: 'Current head must be discovered and reviewed; stale head must be ignored', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
