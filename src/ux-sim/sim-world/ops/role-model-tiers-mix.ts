// ROLE-MODEL-TIERS-MIX — exercise the shipped policy, its lint and a synthetic subscription recovery.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLlmPackRaw, type LlmPackRaw } from '../../../kit/resource-facts/llm-pack.js';
import { lintRoles, liveRoleActors, modelForIn, phasePolicyOf, runPhase, type PhaseHeld, type SubscriptionPhase } from '../../../kit/resource-facts/llm-roles.js';
import type { SimWorldScenario } from '../types.js';

const packDir = resolve(import.meta.dir, '../../../../graphs/policies/llm');
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fail = (reason: string, actual: unknown) => ({ ok: false as const, reason, diff: `${reason}: ${JSON.stringify(actual)}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROLE-MODEL-TIERS-MIX',
  title: 'Role tiers and phase mixes drive model change receipts',
  async run(ctx) {
    const loaded = readLlmPackRaw(packDir);
    if (!loaded.raw || loaded.errors.length) return fail('policy pack unreadable', loaded.errors);
    const p = loaded.raw;
    const actors = liveRoleActors();
    ctx.recorder.step('lint: every actor has exactly one tier');
    const baseline = lintRoles(p, { actors });
    // Refusal probes prevent a vacuous clean lint or an empty actor registry from passing.
    const missing = lintRoles(p, { actors: [...actors, { address: 'SIM-UNMAPPED', kind: 'loop' }] });
    const duplicate = structuredClone(p) as LlmPackRaw;
    (duplicate.roles!.roles as unknown[]).push({ match: { address: 'OP' }, tier: 'seat' });
    const duplicated = lintRoles(duplicate, { actors });
    ctx.recorder.event('role-lint.actors', { actors: actors.length, baseline, missing, duplicated });
    if (!actors.some(a => a.address === 'OP') || !actors.some(a => a.address === 'GUARDIAN') || baseline.length ||
        !missing.some(e => e.includes('actor SIM-UNMAPPED has no tier')) ||
        !duplicated.some(e => e.includes('actor OP in 2 tiers'))) return fail('actor tier lint', { baseline, missing, duplicated });

    ctx.recorder.step('lint: both phase columns are defined');
    const badSub = structuredClone(p) as LlmPackRaw;
    const badNoSub = structuredClone(p) as LlmPackRaw;
    delete ((badSub.roles!.tiers as Record<string, Record<string, unknown>>).seat!).subscription;
    delete ((badNoSub.roles!.tiers as Record<string, Record<string, unknown>>).seat!)['no-subscription'];
    const subErrors = lintRoles(badSub);
    const noSubErrors = lintRoles(badNoSub);
    ctx.recorder.event('role-lint.phases', { subErrors, noSubErrors });
    if (!subErrors.some(e => e.includes('tiers.seat.subscription: missing')) ||
        !noSubErrors.some(e => e.includes('tiers.seat.no-subscription: missing'))) return fail('phase mix lint', { subErrors, noSubErrors });

    ctx.recorder.step('synthetic phase transition and role model receipts');
    const now = Date.parse('2026-12-01T09:00:00Z');
    const stateFile = join(ctx.universeRoot, 'phase.json');
    writeFileSync(stateFile, JSON.stringify({ phase: 'no-subscription', since: '2026-12-01T07:00:00.000Z', why: 'exhausted' }));
    const notices: string[] = [];
    const phase = runPhase(phasePolicyOf(p), {
      now: () => now,
      sample: () => ({ at: '2026-12-01T09:00:00.000Z', levels: { 'openai-codex:sim': { level: 'L0' } } }),
      readPrev: () => JSON.parse(readFileSync(stateFile, 'utf8')) as PhaseHeld,
      writeNow: h => writeFileSync(stateFile, JSON.stringify(h)),
      announce: (from, to) => { notices.push(`${from}->${to.phase}`); },
    });
    const alias = (subject: { address: string } | { use: string }, ph: SubscriptionPhase) => modelForIn(p, subject, ph)?.order.map(m => m.alias) ?? null;
    const receipts = {
      transition: [phase.from, phase.phase, phase.changed], notices,
      coordinator: [alias({ address: 'TC' }, 'no-subscription'), alias({ address: 'TC' }, phase.phase)],
      hand: [alias({ use: 'hand-medium' }, 'no-subscription'), alias({ use: 'hand-medium' }, phase.phase)],
      review: [modelForIn(p, { use: 'review' }, 'no-subscription')?.mix, modelForIn(p, { use: 'review' }, phase.phase)?.mix],
    };
    ctx.recorder.event('role-model.transition', receipts);
    const expected = {
      transition: ['no-subscription', 'subscription', true], notices: ['no-subscription->subscription'],
      coordinator: [['gemini-acp'], ['terra']],   // LLM-HYDROGEN-SUB-FIRST: agy Hydrogen before OpenRouter
      hand: [['glm', 'glm-flash'], ['agy', 'terra']],
      review: [{ 'claude-acp': 50, 'gemini-acp': 50 }, { terra: 50, 'claude-acp': 50 }],
    };
    if (!equal(receipts, expected)) return fail('role model transition receipt', receipts);
    return { ok: true };
  },
}];
