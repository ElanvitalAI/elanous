import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-67099-PROOF', title: 'Review placement recovers after host cooldown',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-placement');
    mkdirSync(root, { recursive: true });
    const card = loadCard('review-loop'); const home = agentHome(root, 'review-loop');
    const pr = 66560; const head = 'abcd'.repeat(10); const base = Date.parse('2027-01-04T01:00:00Z');
    let waiting = false; const starts: Array<{ pr: number; host?: string }> = [];
    const deps: ReviewLoopDeps = {
      landRows: () => waiting ? [{ at: new Date(base).toISOString(), pr, head, event: 'decision', cls: 'review-required' }] : [],
      decide: p => ({ pr: p, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      freeSlots: () => 4, result: () => null, alive: () => false,
      logTail: () => JSON.stringify({ refusal: 'review-placement-unavailable', failureReason: 'mshq: review cap 0' }),
      fleetRoom: () => ({ review: ['mshq'], judge: [] }),
      start: (p, _h, _r, _l, options) => { starts.push({ pr: p, host: options?.fleetHost }); return { ok: true, token: `token-${starts.length}`, pid: 7001 }; },
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
    };
    const body = createReviewLoopBody({ stateRoot: root, card }, deps);
    const tick = (ms: number) => withPolicies(card.policies, async () => {
      const c = { now: new Date(ms), card } as BodyCtx;
      const obs = await body.observe(c) as Observation;
      for (const action of body.plan(obs, c)) await body.actions[action.action]!.run(action.target ?? '', { ...c, obs, by: 'sim' });
    });
    // source: #67099 — three refusals reach the shipped same-head maximum.
    for (let i = 0; i < 3; i++) {
      const at = base + i * 31 * 60_000;
      const state = readReviewLoopState(home);
      state.runs.push({ pr, head, reviewer: 'terra', token: `refusal-${i}`, pid: 7000 + i, startedAt: new Date(at).toISOString(), attempt: i, log: `refusal-${i}`, fleet: true, fleetHost: 'mshq' });
      if (!writeReviewLoopState(home, state)) return simWorldFailure('could not write synthetic run');
      await tick(at);
    }
    const refusal = readReviewLoopState(home).fleetRefusals?.[0];
    if (refusal?.attempts !== 3 || refusal.terminal !== true || refusal.reason !== 'mshq: review cap 0') return simWorldFailure('three host refusals were not recorded');
    waiting = true;
    await tick(refusal.until - 1);
    if (starts.length !== 0) return simWorldFailure('host retried before cooldown expired');
    await tick(refusal.until);
    ctx.recorder.event('placement.recovery', { starts, refusal });
    if (starts.slice().length !== 1 || starts[0]?.pr !== 66560 || starts[0]?.host !== 'mshq') return simWorldFailure('same PR/head did not retry on recovered host after cooldown');
    await tick(refusal.until);
    if (starts.slice().length !== 1) return simWorldFailure('active review was dispatched twice');
    return { ok: true };
  },
}];
