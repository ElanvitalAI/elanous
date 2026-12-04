import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLlmPackRaw } from '../../../kit/resource-facts/llm-pack.js';
import { modelForIn, phasePolicyOf, runPhase, type PhaseHeld, type PhaseSample, type SubscriptionPhase } from '../../../kit/resource-facts/llm-roles.js';
import { guardianSupplyLanes } from '../../../loop-agent/v3/scale-dispatch.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

type SupplyEvidence = {
  transition: { from: string | null; to: string; changed: boolean; implementationSwitched: boolean; reviewSwitched: boolean } | null;
  consumers: { ledger: readonly string[]; directPolicyReads: number } | null;
  fulfillment: { requested: number; fulfilled: number; rate: number } | null;
};

/** Null means unobserved, not zero. All three checks require product receipts. */
export function checkSupplyEvidence(e: SupplyEvidence): SimWorldScenarioOutcome {
  const t = e.transition;
  const transition = t !== null && t.from === 'no-subscription' && t.to === 'subscription' && t.changed && t.implementationSwitched && t.reviewSwitched;
  const c = e.consumers;
  const consumers = c !== null && c.directPolicyReads === 0 && c.ledger.length === 4 && ['implementation', 'review', 'verdict', 'loop-voice'].every(x => c.ledger.includes(x));
  const k = e.fulfillment;
  const fulfillment = k !== null && k.requested === 8 && k.fulfilled === 8 && k.rate === 1;
  if (transition && consumers && fulfillment) return { ok: true };
  return { ok: false, reason: 'guardian supply evidence unavailable', diff: `guardian supply evidence unavailable: transition=${transition} consumers=${consumers} fulfillment=${fulfillment}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-LLM-SUPPLY',
  title: 'Guardian LLM supply transition, ledger routing, and fulfillment',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'phase.json');
    let clock = Date.parse('2026-12-04T12:00:00.000Z');
    let sample: PhaseSample = { at: new Date(clock).toISOString(), levels: { 'openai-codex:synthetic': { level: 'L3' } } };
    const ports = {
      now: () => clock,
      sample: () => sample,
      readPrev: (): PhaseHeld | null => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as PhaseHeld : null,
      writeNow: (h: PhaseHeld) => writeFileSync(path, JSON.stringify(h)),
      announce: (from: string | null, to: PhaseHeld) => ctx.recorder.event('guardian.phase-announcement', { from, to: to.phase }),
    };
    const pack = readLlmPackRaw(resolve(import.meta.dir, '../../../../graphs/policies/llm'));
    if (!pack.raw?.roles) throw new Error(`LLM role policy unavailable: ${pack.errors.join('; ')}`);
    const policy = phasePolicyOf(pack.raw);
    const before = runPhase(policy, ports);
    const reviewBefore = guardianSupplyLanes('review-loop');
    clock += 31 * 60_000;
    sample = { at: new Date(clock).toISOString(), levels: { 'openai-codex:synthetic': { level: 'L0' } } };
    const after = runPhase(policy, ports);
    const reviewAfter = guardianSupplyLanes('review-loop');
    const model = (use: string, phase: SubscriptionPhase) => modelForIn(pack.raw!, { use }, phase)?.order.map(m => m.alias) ?? null;
    const phaseProbe = {
      transition: [before.phase, after.phase, after.changed],
      implementation: [model('hand-medium', before.phase), model('hand-medium', after.phase)],
      review: [model('review', before.phase), model('review', after.phase)],
      reviewLanes: [reviewBefore, reviewAfter],
    };
    ctx.recorder.event('guardian.phase-probe', phaseProbe);
    const expectedPolicy = {
      transition: ['no-subscription', 'subscription', true],
      implementation: [['glm', 'glm-flash'], ['agy', 'terra']],
      review: [['claude-acp', 'gemini-acp'], ['terra', 'claude-acp']],
    };
    if (JSON.stringify({ transition: phaseProbe.transition, implementation: phaseProbe.implementation, review: phaseProbe.review }) !== JSON.stringify(expectedPolicy)) {
      return { ok: false, reason: 'guardian phase policy mismatch', diff: `guardian phase policy mismatch: ${JSON.stringify(phaseProbe)}` };
    }
    // No product API currently exposes the requested four consumer receipts or KPI.
    // A phase-policy result or a null lane is not a supply receipt.
    const evidence: SupplyEvidence = { transition: null, consumers: null, fulfillment: null };
    ctx.recorder.event('guardian.supply-evidence', evidence);
    ctx.recorder.event('guardian.supply-transition-expectation', {
      observed: evidence.transition,
      expected: { from: 'no-subscription', to: 'subscription', changed: true, implementationSwitched: true, reviewSwitched: true },
    });
    ctx.recorder.event('guardian.supply-consumers-expectation', {
      observed: evidence.consumers,
      expected: { ledger: ['implementation', 'review', 'verdict', 'loop-voice'], directPolicyReads: 0 },
    });
    ctx.recorder.event('guardian.supply-fulfillment-expectation', {
      observed: evidence.fulfillment,
      expected: { requested: 8, fulfilled: 8, rate: 1 },
    });
    return checkSupplyEvidence(evidence);
  },
}];
