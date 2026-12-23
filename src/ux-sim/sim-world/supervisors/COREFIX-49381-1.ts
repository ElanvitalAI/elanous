import { runChildHarnessPregateScene } from '../land/child-harness-pregate-from-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49381-1',
  title: 'Launcher transfer failures preserve classified red receipts',
  async run(ctx) {
    for (const seed of [1, 2, 3]) {
      const result = await runChildHarnessPregateScene({ ...ctx, seed, failScp: true });
      if (!result.ok) return { ok: false, reason: result.reason, diff: `seed ${seed}: ${result.diff}` };
      if (result.observation?.sshFailure.workerInvoked !== false) return { ok: false, diff: `seed ${seed}: worker ran after transfer failed` };
    }
    return { ok: true };
  },
}];
