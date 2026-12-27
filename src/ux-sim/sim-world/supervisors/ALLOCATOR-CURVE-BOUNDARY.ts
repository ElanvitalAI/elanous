import { checkSites, readRegistry } from '../../../../scripts/ratchets/llm-curve-door.js';
import { DEFAULT_ALLOC_TTL_MS } from '../../../allocation/alloc.js';
import { decideAllocation, type AllocRequest } from '../../../allocation/allocator.js';
import { effectivePolicy } from '../../../allocation/policy.js';
import { loadMix } from '../../../kit/resource-facts/llm-mix.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALLOCATOR-CURVE-BOUNDARY',
  title: 'Allocator respects the first zero on the usage curve below the fixed cap',
  async run(ctx) {
    const policy = effectivePolicy([]);
    const provider = 'claude';
    const primary = policy.providers[provider];
    const fallback = primary?.stepDownTo;
    const points = loadMix().policy?.usageCurve?.points[provider];
    const off = points?.find(([, factor]) => factor === 0)?.[0];
    const on = points?.filter(([, factor]) => factor > 0).at(-1)?.[0];
    if (!fallback || !primary?.windowCapPct || off === undefined || on === undefined || !(on < off && off < primary.windowCapPct))
      return simWorldFailure('Expected a positive point then a zero below the primary cap and a step-down provider');

    const req: AllocRequest = {
      who: { kind: 'seat', id: 'OP', source: 'env:ELANOUS_SEAT', chain: [] },
      purpose: { kind: 'review', ref: ctx.scenarioId }, resource: { type: 'llm', provider },
      amount: {}, ttlMs: DEFAULT_ALLOC_TTL_MS,
    };
    const now = new Date(ctx.seed);
    function request(usedPercent: number | null, budget = policy) {
      const snapshot = { ts: now.getTime(), accounts: [{ provider, account: 'sim', usedPercent, status: 'ok' }] };
      const decision = decideAllocation(req, [], budget, snapshot, now);
      ctx.recorder.event('allocator.curve', { snapshot, fallback: budget.providers[provider]?.stepDownTo, decision });
      return decision.status === 'granted' && decision.resource.type === 'llm'
        ? [decision.mode, decision.resource.provider] : [decision.status];
    }
    const alone = { ...policy, providers: { [provider]: { windowCapPct: primary.windowCapPct } } };
    const violations = checkSites(readRegistry()).filter(v => v.state !== 'door');
    const seen = { positive: request(on), unknown: request(null), zero: request(off), alone: request(off, alone), violations };
    const expected = { positive: ['granted', provider], unknown: ['granted', provider],
      zero: ['stepped-down', fallback], alone: ['queued'], violations: [] };
    return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ seen, expected }), 'allocator usage curve');
  },
}];
