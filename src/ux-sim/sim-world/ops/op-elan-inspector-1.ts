import { join } from 'node:path';
import { simWorldScenarios as inspector } from '../elan-organ/op-elan-inspector.js';
import { inspectArrivals } from '../supervisors/op-elan-inspector.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-INSPECTOR-1',
  title: 'OP inspector preserves ordinary intake and escalates repeat and omission events',
  async run(ctx) {
    const events = [1, 2, 3, 4, 5, 5].map(at => ({
      id: `rx-${at}`, at, source: 'detection' as const, sender: 'PULSE', kind: 'idle-with-work',
      stage: 'idle_hands_with_ready_cells', prescription: 'repeated', body: 'Ready work',
    }));
    const results = inspectArrivals(join(ctx.universeRoot, 'repeat'), events);
    const ordinary = inspectArrivals(join(ctx.universeRoot, 'ordinary'), [1, 600000, 600001].map(at => ({
      id: `incident-${at}`, at, source: 'incident' as const, sender: 'PULSE', kind: 'kpi-drop',
      stage: 'idle_hands_with_ready_cells', body: 'Owner review',
    })));
    ctx.recorder.event('op.inspector.arrivals', { results, ordinary });
    if (results.map(r => r.intervention ?? '-').join() !== '-,-,narrow,-,stop,stop' ||
        results.map(r => r.decision).join() !== 'direct,direct,direct,direct,reject,reject' ||
        results[4]?.reason !== 'inspector-stop' || results.map(r => r.cards).join() !== '0,0,0,0,1,0') {
      return simWorldFailure('Unexpected repeat escalation or duplicate OP card', JSON.stringify(results));
    }
    if (!ordinary.every(r => r.decision === 'direct' && r.reason === 'over-budget' && !r.intervention) ||
        ordinary.map(r => r.cards).join() !== '0,0,1') {
      return simWorldFailure('Unexpected ordinary routing or omission timing', JSON.stringify(ordinary));
    }
    // Retain the original inspector's brain fallback, closed receipt and invalid action checks.
    return inspector[0]!.run(ctx);
  },
}];
