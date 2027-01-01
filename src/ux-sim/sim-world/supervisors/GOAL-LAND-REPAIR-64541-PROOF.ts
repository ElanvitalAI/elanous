import { join } from 'node:path';
import { redOf } from '../fleet/host-memory-ledger-bodies.js';
import { productionStop } from '../gate/memory-seat-production-stop.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64541-PROOF',
  title: 'Fleet memory seats share the type-check ledger',
  async run(ctx) {
    for (const [name, directory] of [
      ['', 'completion'],
      ['-TIME-OVER', 'wait'],
      ['-FORCED-STOP', 'forced-stop'],
      ['-DEAD-OWNER', 'dead-owner'],
      ['-STOP-REFUSED', 'stop-refused'],
      ['-CHECK-INSIDE', 'type-check'],
    ] as const) {
      const error = await redOf(name, join(ctx.universeRoot, directory));
      ctx.recorder.event('memory-seat', { name, ok: error === null });
      if (error !== null) return simWorldFailure(`Memory seat ${directory} differs`, error);
    }
    const stopped = await productionStop(join(ctx.universeRoot, 'production-stop'));
    ctx.recorder.event('production-stop', { stopped });
    if (JSON.stringify(stopped) !== JSON.stringify(['stopped', true, 'SIGKILL', 0])) {
      return simWorldFailure('Production forced stop differs', JSON.stringify(stopped));
    }
    return { ok: true };
  },
}];
