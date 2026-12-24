import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { liveReviewSwapPorts, reviewerSwapLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { reviewFacts } from './REVIEWER-SWAP-BLAMES-ITS-OWN-FAILURES.js';
import { emptyReviewLoopState, writeReviewLoopState, type ReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-22T07:50:31.299Z');
const head = 'a'.repeat(40);

async function exercise(root: string, log: string) {
  const card = loadCard('review-loop');
  const home = agentHome(root, card.id);
  let alive = true;
  const deps: ReviewLoopDeps = {
    landRows: () => [{ pr: 50656, head, at: now.toISOString(), event: 'decision', cls: 'review-required' }],
    landQueueP0: () => new Set(), trainRequests: () => [], overCap: () => null,
    decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    freeSlots: () => 1, result: () => null, alive: () => alive, logTail: () => log,
    start: () => ({ ok: true, token: 'one', pid: 50656 }), release: () => {}, heartbeat: () => {}, stop: () => false,
    writeTriage: () => false, post: () => null,
  };
  const body = createReviewLoopBody({ stateRoot: root, card }, deps);
  const tick = (at: Date) => withPolicies(card.policies, async () => {
    const ctx = { now: at, card } as BodyCtx;
    const obs = await body.observe(ctx), plan = body.plan(obs, ctx);
    for (const step of plan) await body.actions[step.action]!.run(step.target, { ...ctx, obs, by: card.address });
    return plan.map(step => step.action);
  });
  const start = await tick(now);
  alive = false;
  const settle = await tick(new Date(now.getTime() + 60_000));
  return { start, settle, streak: readReviewLoopState(home).overload.terra?.streak ?? 0 };
}

type End = 'done' | 'failed' | 'overload';
function swapWorld(root: string, ends: readonly End[], claudeAccount: string | null = 'sim') {
  const home = join(root, 'loop-agents', 'review-loop');
  mkdirSync(home, { recursive: true });
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  const state = emptyReviewLoopState();
  const runs = [{ reviewer: 'claude-acp', end: 'done' as const }, ...ends.map(end => ({ reviewer: 'terra', end }))];
  for (const [i, run] of runs.entries()) {
    const at = new Date(now.getTime() - (runs.length - i) * 60_000), pr = 50700 + i;
    if (!requestReview(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok) throw new Error('fixture request failed');
    if (!recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: run.reviewer, reviewed: run.end === 'done', verdict: run.end === 'done' ? 'warn' : null,
      ...(run.end === 'overload' ? { overload: true } : {}), failed: run.end !== 'done', failureReason: run.end === 'done' ? null : 'failure' }, at).ok) throw new Error('fixture result failed');
    state.picks.push({ at: at.toISOString(), pr, reviewer: run.reviewer });
    if (run.end !== 'done') (state.headRuns ??= {})[`${pr}@${head}`] = { n: 3, at: at.toISOString() };
  }
  if (!writeReviewLoopState(home, state)) throw new Error('fixture state failed');
  const pull = reviewerSwapLever(liveReviewSwapPorts(root, reviewFacts(now.getTime(), claudeAccount)))({} as never, now);
  return { pull: pull.ok, state: readReviewLoopState(home), out: Object.keys(readReviewLoopState(home).overload).sort() };
}

async function selected(root: string, state: ReviewLoopState, minute: number) {
  const card = loadCard('review-loop'), home = agentHome(root, card.id);
  mkdirSync(home, { recursive: true });
  if (!writeReviewLoopState(home, state)) throw new Error('fixture state failed');
  let reviewer: string | null = null;
  const deps: ReviewLoopDeps = {
    landRows: () => [{ pr: 50999, head, at: now.toISOString(), event: 'decision', cls: 'review-required' }],
    landQueueP0: () => new Set(), trainRequests: () => [], overCap: () => null,
    decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra', 'claude-acp'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 2, fingerprint: '', line: '' }),
    freeSlots: () => 1, result: () => null, alive: () => false, logTail: () => '',
    start: (_pr, _head, who) => { reviewer = who; return { ok: true, token: 'chosen', pid: 50999 }; },
    release: () => {}, heartbeat: () => {}, stop: () => false, writeTriage: () => false, post: () => null,
  };
  const body = createReviewLoopBody({ stateRoot: root, card }, deps);
  const actions = await withPolicies(card.policies, async () => {
    const ctx = { now: new Date(now.getTime() + minute * 60_000), card } as BodyCtx;
    const obs = await body.observe(ctx), plan = body.plan(obs, ctx);
    for (const step of plan) await body.actions[step.action]!.run(step.target, { ...ctx, obs, by: card.address });
    return plan.map(step => step.action);
  });
  return { reviewer, actions };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COREFIX-50656', title: 'A review tick attributes multiline limits to their source',
  async run(ctx) {
    const cases: [string, string, number][] = [
      ['github-three', 'GitHub API error\nrequest failed\nrate limit exceeded', 0],
      ['github-blank', 'GitHub API error\n\nrate limit exceeded', 0],
      ['provider-github-elsewhere', 'GitHub read succeeded\nprovider API error\n429 too many requests', 1],
      ['both', 'GitHub API error\nrequest failed\nrate limit exceeded\nprovider API error\n429 too many requests', 1],
      ['named-provider', 'GitHub read succeeded\nAnthropic API error\n429 too many requests', 1],
      ['provider', 'provider API error\nrequest failed\nrate limit exceeded', 1],
      ['github-one', 'GitHub: API rate limit exceeded\nexit 1', 0],
      ['github-two', 'GitHub API error\nrate limit exceeded', 0],
      ['governor', 'gh-governor: GraphQL 429', 0],
      ['structured-github', '{"failureReason":"GitHub API error: rate limit exceeded"}', 0],
      ['structured-provider', 'gh ok\n{"failureReason":"terra: 429 too many requests"}', 1],
      ['provider-one', 'model overloaded, try again', 1],
    ];
    const failures = swapWorld(join(ctx.universeRoot, 'own-failures'), ['failed', 'failed']);
    const overloaded = swapWorld(join(ctx.universeRoot, 'overloaded'), ['overload', 'overload']);
    const alone = swapWorld(join(ctx.universeRoot, 'last-reviewer'), ['overload', 'overload'], null);
    const before = await selected(join(ctx.universeRoot, 'before-ten'), overloaded.state, 9);
    const after = await selected(join(ctx.universeRoot, 'after-ten'), overloaded.state, 10);
    const started = structuredClone(overloaded.state);
    started.picks.push({ at: new Date(now.getTime() + 3 * 60_000).toISOString(), pr: 50800, reviewer: 'claude-acp' });
    const continued = await selected(join(ctx.universeRoot, 'started-before-ten'), started, 10);
    const errors: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      if (failures.pull || failures.out.length !== 0) errors.push(`${part}: repeated own failures expected no swap, observed ${JSON.stringify(failures.out)}`);
      if (!overloaded.pull || JSON.stringify(overloaded.out) !== '["terra"]') errors.push(`${part}: two provider overloads expected terra swapped, observed ${JSON.stringify(overloaded.out)}`);
      if (alone.pull || alone.out.length !== 0) errors.push(`${part}: last reviewer expected no swap, observed ${JSON.stringify(alone.out)}`);
      if (before.reviewer !== 'claude-acp' || !before.actions.includes('review')) errors.push(`${part}: no start at minute 9 expected real review by claude-acp, observed ${JSON.stringify(before)}`);
      if (after.reviewer !== 'terra' || !after.actions.includes('review')) errors.push(`${part}: no start at minute 10 expected real review by terra, observed ${JSON.stringify(after)}`);
      if (continued.reviewer !== 'claude-acp' || !continued.actions.includes('review')) errors.push(`${part}: start at minute 3 expected real review by claude-acp at minute 10, observed ${JSON.stringify(continued)}`);
    }
    for (const [name, log, expected] of cases) {
      const got = await exercise(join(ctx.universeRoot, name), log);
      for (const part of ['C1', 'E1', 'U1']) {
        if (got.streak !== expected) errors.push(`${part}: ${name} expected overload streak ${expected}, observed ${got.streak}`);
        if (!got.start.includes('review') || !got.settle.includes('settle')) errors.push(`${part}: ${name} expected real review and settle actions, observed ${JSON.stringify(got)}`);
      }
    }
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
