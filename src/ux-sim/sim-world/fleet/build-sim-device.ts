import { scene } from './lent-spot-gives-work-back-first.js';
import { checkCapsuleCleanup } from './unchanged-capsule-copy-goes.js';
import { join } from 'node:path';
import { loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...scene, id: 'FLEET-BUILD-SIM-DEVICE',
  async run(ctx) {
    const cleanupErrors = checkCapsuleCleanup(join(ctx.universeRoot, 'unchanged-capsule'));
    if (cleanupErrors.length) return { ok: false, diff: cleanupErrors.join(' | ') };
    const device = await scene.run(ctx);
    if (!device.ok) return device;
    const rows = [
      { goal: 'NO-PROOF', class: 'no-change', reason: 'gave up with work left: proof scene was never written', wallMin: null, peakRssMb: null, body: 'child-harness' },
      { goal: 'PARTIAL', class: 'no-change', reason: 'gave up with work left: only a part was done', wallMin: null, peakRssMb: null, body: 'child-harness' },
    ] as GoalOutcome[];
    nameFailures(rows, loadCausePolicy());
    if (rows[0]!.cause !== 'missing-proof-evidence') return { ok: false, diff: `missing proof cause: ${rows[0]!.cause}` };
    if (rows[1]!.cause !== 'partial-completion') return { ok: false, diff: `partial completion cause: ${rows[1]!.cause}` };
    return { ok: true };
  },
}];
