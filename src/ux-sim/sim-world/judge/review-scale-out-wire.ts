// REVIEW-SCALE-OUT-WIRE: exercise the existing review scale scenarios and the actual review-loop KPI.
// A synthetic run is not an operational sample; a live sample remains a separate board requirement.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, readReviewResultView, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { reviewWaitItems, scaleDispatchOnce } from '../../../loop-agent/v3/scale-dispatch.js';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { buildCapsuleDoorInvocation } from '../../../kit/loop-scale-out/capsule-executor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { simWorldScenarios as existing } from '../supervisors/judge-scale-out.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const remoteMissing = 'security-review capsule invocation does not execute on the leased remote host';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SCALE-OUT-WIRE',
  title: 'Review scale-out wiring, queue recovery, and operational sample',
  async run(ctx) {
    // These real executor scenarios have independent literal checks, including 0 double reviews.
    for (const id of ['RSO-REVIEW-BURST', 'RSO-REVIEWER-FAILOVER', 'RSO-REMOTE-SPREAD', 'RSO-BUDGET-GATE', 'RSO-SUPPLY-SWITCH', 'RSO-TICK-FAIL-DISPATCH']) {
      const scenario = existing.find(s => s.id === id);
      if (!scenario) return { ok: false, reason: `missing ${id}`, diff: `missing ${id}` };
      const outcome = await scenario.run(ctx);
      ctx.recorder.event('review-scale.row', { id, ok: outcome.ok });
      if (!outcome.ok) return outcome;
    }

    // A same-head saved result is read by the real loop, not a manufactured KPI.
    const root = join(ctx.universeRoot, 'review-kpi');
    const results = join(root, 'results');
    mkdirSync(results, { recursive: true });
    const pr = 51001;
    const head = 'abcdef0123456789abcdef0123456789abcdef01';
    const rows = [{ at: '2026-12-01T08:50:00.000Z', pr, head, event: 'decision', cls: 'review-required' }];
    const deps: ReviewLoopDeps = {
      landRows: () => rows,
      decide: p => ({ pr: p, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 0, result: (p, h) => readReviewResultView(results, p, h),
      alive: () => false, logTail: () => '', start: () => ({ ok: false, why: 'synthetic' }),
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
    };
    const card = loadCard('review-loop');
    const body = createReviewLoopBody({ stateRoot: root, card }, deps);
    const tickCtx = { now: new Date('2026-12-01T09:00:00.000Z'), card } as BodyCtx;
    const policies = { overload_streak_max: 2, overload_cool_min: 30, swap_no_start_min: 10, no_result_min: 15, retry_max: 1, same_head_run_max: 3, review_waiting_max: 0, train_request_max_age_min: 720 };
    const before = await withPolicies(policies, async () => body.observe(tickCtx));
    writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: head, reviewer: 'terra' }));
    const after = await withPolicies(policies, async () => body.observe(tickCtx));
    ctx.recorder.event('review-scale.kpi', { before: before.kpi, after: after.kpi });
    if (before.kpi !== 1 || after.kpi !== 0) return { ok: false, reason: 'review_waiting did not recover to zero', diff: `review_waiting expected 1 -> 0, got ${before.kpi} -> ${after.kpi}` };

    // Drive the real dispatch and build its actual door invocation for a leased remote host.
    const agent = lintAgentDir(join(repo, 'graphs/loop-agents/review-loop'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    if (!agent?.scale) return { ok: false, reason: 'review-loop scale policy missing', diff: 'review-loop scale policy missing' };
    const now = Date.parse('2026-12-01T09:00:00.000Z');
    const registry = new WorkerRegistryStore(join(ctx.universeRoot, 'workers.sqlite'), () => new Date(now));
    try {
      const incoming = reviewWaitItems([{ pr, head, since: '2026-12-01T08:50:00.000Z' }], now, 120_000);
      const result = scaleDispatchOnce({ agent, registry, nowMs: now, incoming: () => incoming,
        hosts: () => [{ name: 'sim-remote', freeSlots: 4, healthy: true }], budgetGate: { authorize: () => ({ ok: true }) },
        supplyLanes: () => null, kindCaps: () => ({ 'security-review': 4 }), postCard: () => {} });
      const state = loadScaleState(registry, agent.id);
      ctx.recorder.event('review-scale.dispatch', { leased: result.leased, state });
      // An operational sample cannot be established by a simulated invocation.
      // The leased-host check below intentionally does not mistake an accounting label for remote execution.
      const lease = state?.active[0]?.lease;
      if (result.leased !== 1 || !lease) return { ok: false, reason: 'remote review was not leased', diff: `expected one remote lease, got ${result.leased}` };
      const door = buildCapsuleDoorInvocation(lease);
      const remote = door.ok && ((door.invocation.command === 'ssh' && door.invocation.args.includes('sim-remote')) ||
        door.invocation.args.some((arg, i, args) => (arg === '--host' || arg === '--remote') && args[i + 1] === 'sim-remote'));
      ctx.recorder.event('review-scale.remote-door', { door, remote });
      if (!remote) return { ok: false, reason: remoteMissing, diff: `${remoteMissing}: ${JSON.stringify(door)}` };
      return { ok: true };
    } finally { registry.close(); }
  },
}];
