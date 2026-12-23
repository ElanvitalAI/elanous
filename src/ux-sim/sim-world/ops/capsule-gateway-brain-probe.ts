// Partial evidence: a gateway with no selected brain must wait. Gateway transport and fallback remain unproved.
import { accountPinFor, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-GATEWAY-BRAIN-PROBE',
  title: 'Partial: refuse a gateway capsule when no brain is available',
  async run(ctx) {
    const pin = accountPinFor(true, loadFleetConductorPolicy().placement.account,
      () => ({ verdict: 'credits', provider: 'openrouter', account: null, model: 'fixture/fallback', why: 'available' }),
      { url: null, backend: null, why: 'no live brain' }, { wait: 'no mission brain: login missing' }, true);
    ctx.recorder.event('gateway-brain-wait', { wait: pin.wait, hasEnvironment: !!pin.env });
    if (pin.wait !== 'no mission brain: login missing' || pin.account !== null || pin.env !== undefined)
      return { ok: false, diff: 'A gateway without a selected brain must wait without a fallback environment' };
    return { ok: false, diff: 'Gateway capability probe and real worker fallback remain unproved', reason: 'Gateway capability probe and real worker fallback remain unproved' };
  },
}];
