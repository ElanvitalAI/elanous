import type { CapsuleDoorRunner } from '../../kit/loop-scale-out/capsule-executor.js';

export function withReviewSlots(runner: CapsuleDoorRunner, slots: import('../../kit/stage-ledger/review.js').ReviewSlotPort): CapsuleDoorRunner {
  return { async run(ctx) {
    const item = ctx.lease.item;
    if (item.kind !== 'security-review') return runner.run(ctx);
    if (!item.pr) return { ok: false, exitCode: 1, summary: 'security review requires a PR', verdict: 'HOLD' };
    const slot = slots.acquire({ pr: String(item.pr), head: item.head, seat: 'scale-out', engine: ctx.lease.lane ?? 'scale-out' });
    // CAPSULE-OUTCOME-CLASS: a busy review slot is the slot's, not the PR's — infra (no attempt spent)
    if (slot.status !== 'acquired' || !slot.token) return { ok: false, exitCode: 1, summary: `review slot unavailable: ${slot.reason ?? slot.status}`, verdict: 'HOLD', outcomeClass: 'infra' };
    let outcome: Record<string, unknown> = { status: 'failed' };
    try {
      const result = await runner.run({ ...ctx, invocation: { ...ctx.invocation, env: { ...ctx.invocation.env, ELANOUS_REVIEW_SLOT_TOKEN: slot.token } } });
      outcome = { status: result.ok ? 'done' : 'failed', reason: result.reason ?? result.summary };
      return result;
    } finally { slots.release(slot.token, outcome); }
  } };
}

/** The repo a capsule door runs in (cwd ⊕ GH_REPO) — the land repo the in-tick review uses · {} = unresolved (fail-open: as before). */
export function capsuleRepoContext(): { cwd?: string; env?: Record<string, string> } {
  try {
    const { resolveLandRepo } = require('../../land-graph/land-repo.js') as typeof import('../../land-graph/land-repo.js'); // not the land CLI: the desk reads this every pass
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    const repo = resolveLandRepo({ defaultRoot: HQ_REPO_DIR });
    return { ...(repo.root ? { cwd: repo.root } : {}), ...(repo.slug ? { env: { GH_REPO: repo.slug } } : {}) };
  } catch { return {}; }
}

/** ELAN-CAPSULE-TASK: wrap the door runner for the kinds `scale.elan` names (null = the plain door). Evidence dirs = RES pregate
 *  receipts (seat state) ⊕ the instance's review results — the same files the plain door's consumers read. */
export function elanCapsuleRunnerFor(spec: { readonly template: string; readonly kinds: readonly string[] } | null,
  inner: import('../../kit/loop-scale-out/capsule-executor.js').CapsuleDoorRunner): import('../../kit/loop-scale-out/capsule-executor.js').CapsuleDoorRunner {
  if (!spec) return inner;
  try {
    const er = require('../../kit/loop-scale-out/elan-runner.js') as typeof import('../../kit/loop-scale-out/elan-runner.js');
    const { seatStateRoot } = require('../bodies/run-lifecycle-shared.js') as typeof import('../bodies/run-lifecycle-shared.js');
    const { defaultReviewResultsDir } = require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js');
    const cwd = capsuleRepoContext().cwd;
    return er.elanCapsuleRunner(inner, spec, er.liveElanCapsulePorts({ ...(cwd ? { cwd } : {}), seatStateRoot: seatStateRoot(), reviewResultsDir: defaultReviewResultsDir() }));
  } catch (e) {
    // fail-open with a reason (Terra #43005 r2): the plain door runs every lease and each receipt says why the Elan layer is off
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 120);
    try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('loop', 'scale-elan-runner-unavailable', { template: spec.template, why }); } catch { /* logging never blocks */ }
    return { async run(ctx) { const o = await inner.run(ctx); return { ...o, summary: `elan layer unavailable (${why}) → plain door · ${o.summary}`.slice(0, 300) }; } };
  }
}
