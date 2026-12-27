// The real tick and resident choice table, with only its external devices replaced.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { withElanOrgans, type ElanObservation, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { emptyReviewLoopState, runKey, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorDef } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-POOL-ORGAN-PICK-SCENE-PROOF',
  title: 'Capped review key is not picked or started by the brain-driven tick',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-organ');
    const card = loadCard('review-loop');
    const def = supervisorDef(card);
    ok(def.elan, 'resident brain must be configured');
    const capped = { pr: 55001, head: 'a'.repeat(40) };
    const eligible = { pr: 55002, head: 'b'.repeat(40) };
    const cappedKey = runKey(capped.pr, capped.head);
    const eligibleKey = runKey(eligible.pr, eligible.head);
    const home = agentHome(root, card.id);
    const state = emptyReviewLoopState();
    state.headRuns = { [cappedKey]: { n: 3, at: '2026-12-09T06:00:00Z' } };
    ok(writeReviewLoopState(home, state));
    let free = 0;
    const starts: number[] = [];
    const prompts: string[] = [];
    const receipts: Array<Record<string, unknown>> = [];
    const deps: ReviewLoopDeps = {
      landRows: () => [capped, eligible].map(w => ({ ...w, at: '2026-12-09T05:00:00Z', event: 'decision', cls: 'review-required' })),
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'synthetic reviewer' }),
      freeSlots: () => free, hostRoom: () => null, currentHeads: () => null,
      authorFamilies: () => [], result: () => null, alive: () => false, logTail: () => '',
      start: pr => { starts.push(pr); return { ok: true, token: 'synthetic', pid: 1234 }; },
      release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => 1,
    };
    const inner = createReviewLoopBody({ stateRoot: root, card }, deps);
    const brain: ElanOrganDeps = {
      agentId: card.id, existence: 'Synthetic review loop',
      brain: () => ({ model: 'synthetic', async complete(_system, user) {
        prompts.push(user);
        // A concurrent tick spends the once-eligible key after observation, before action.
        state.headRuns = { ...state.headRuns, [eligibleKey]: { n: 3, at: '2026-12-09T07:00:00Z' } };
        ok(writeReviewLoopState(home, state));
        free = 1;
        return { model: 'synthetic', text: JSON.stringify({ picks: [{ action: 'review', target: cappedKey, why: 'try the capped key anyway' }, { action: 'review', target: eligibleKey, why: 'review the offered key' }], missing: [] }) };
      } }),
      receipt: row => { receipts.push(row); },
    };
    const actionResults: Array<{ target: string; ok: boolean; line: string }> = [];
    const review = inner.actions.review!;
    const observedBody = { ...inner, actions: { ...inner.actions, review: { ...review, async run(target: string, actionCtx: Parameters<typeof review.run>[1]) {
      const result = await review.run(target, actionCtx);
      actionResults.push({ target, ok: result.ok, line: result.line });
      return result;
    } } } };
    const body = withElanOrgans(observedBody, def.elan, brain);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 1, beat: () => {} };
    const t0 = Date.parse('2026-12-09T07:00:00Z');
    const observe = await withPolicies(def.policies ?? {}, async () => inner.observe({ now: new Date(t0), stateRoot: root, card } as unknown as BodyCtx)) as ElanObservation;
    const choices = [...(observe.elan?.choices ?? []), ...(observe.elan?.organChoices ?? [])];
    deepStrictEqual(choices.filter(c => c.action === 'review' && c.target === cappedKey).length, 0, 'capped key must not be offered');
    ok(choices.some(c => c.action === 'review' && c.target === eligibleKey), 'eligible recovery must be offered');
    // Exercise the action guard separately: retain a previously offered candidate in a
    // fresh body, then invoke it with the brain's invented key already capped on disk.
    // An observation taken after the cap cannot populate the action's candidate table.
    const actionRoot = join(ctx.universeRoot, 'review-organ-direct');
    const actionHome = agentHome(actionRoot, card.id);
    const actionState = emptyReviewLoopState();
    ok(writeReviewLoopState(actionHome, actionState));
    let actionFree = 0;
    const actionStarts: number[] = [];
    const actionBody = createReviewLoopBody({ stateRoot: actionRoot, card }, {
      ...deps, landRows: () => [{ ...capped, at: '2026-12-09T05:00:00Z', event: 'decision', cls: 'review-required' }],
      freeSlots: () => actionFree,
      start: pr => { actionStarts.push(pr); return { ok: true, token: 'synthetic', pid: 1234 }; },
    });
    const actionCtx = { now: new Date(t0), stateRoot: actionRoot, card } as unknown as BodyCtx;
    const actionObs = await withPolicies(def.policies ?? {}, async () => actionBody.observe(actionCtx)) as ElanObservation;
    ok(actionObs.elan?.organChoices?.some(c => c.action === 'review' && c.target === cappedKey), 'direct guard setup must offer the same key before it is capped');
    actionState.headRuns = { [cappedKey]: { n: 3, at: '2026-12-09T06:00:00Z' } };
    ok(writeReviewLoopState(actionHome, actionState));
    actionFree = 1;
    const directResult = await withPolicies(def.policies ?? {}, async () => actionBody.actions.review!.run(cappedKey, { ...actionCtx, obs: actionObs, by: card.id }));
    ok(directResult.line.includes('시작 안 함') && directResult.line.includes('상한'), `already-capped brain-named key: expected start cap refusal, observed ${JSON.stringify(directResult)}`);
    deepStrictEqual(actionStarts, [], 'already-capped brain-named key: expected zero starts');
    const tick = (at: number) => withPolicies(def.policies ?? {}, async () => tickAgent(card, body, ports, new Date(at), {
      ...(ctx.engine === 'graph' && def.graph ? { graph: def.graph } : {}),
      ...(def.policies ? { policies: def.policies } : {}), ...(def.smart ? { smart: def.smart } : {}),
    }));
    await tick(t0);
    await tick(t0 + (def.elan.selfCheck.afterMin + 1) * 60_000);
    ok(prompts.length > 0, 'synthetic brain must run');
    ok(prompts.some(p => p.includes(`- review ${eligibleKey}`)), 'brain must see eligible review');
    deepStrictEqual(prompts.filter(p => p.includes(`- review ${cappedKey}`)).length, 0, 'brain must not see capped review');
    ok(receipts.some(r => Array.isArray(r.picks) && r.picks.some((p: { action: string; target: string }) => p.action === 'review' && p.target === eligibleKey)), 'brain pick must be accepted');
    deepStrictEqual(receipts.flatMap(r => Array.isArray(r.picks) ? r.picks : []).filter((p: { action: string; target: string }) => p.action === 'review' && p.target === cappedKey).length, 0, 'invented capped pick must be rejected');
    deepStrictEqual(actionResults.filter(r => r.target === cappedKey).length, 0, 'capped key must not reach review.run');
    ok(actionResults.some(r => r.target === eligibleKey && r.line.includes('시작 안 함') && r.line.includes('상한')), `review.run must re-read the cap and refuse the picked key: ${JSON.stringify(actionResults)}`);
    deepStrictEqual(starts, [], 're-read must refuse the newly capped key');
    ctx.recorder.event('review-organ-cap', { cappedKey, eligibleKey, brainTurns: prompts.length, starts });
    return { ok: true };
  },
}];
