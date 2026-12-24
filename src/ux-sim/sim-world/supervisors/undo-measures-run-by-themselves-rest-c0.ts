import { admitLaneLaunch, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { simWorldDevices } from './build-sim-device.js';
import { simWorldScenarios as undoScenes } from './UNDO-MEASURE-WRITES-THE-RECORD.js';
import type { SimWorldScenario } from '../types.js';

// The kernel creates the shipped supervisor policy device in this run's universe.
export { simWorldDevices };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C0',
  title: 'The supervisors device admits work and preserves undo measurement',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const { file } = ctx.device<{ file: string }>('TWO-TIER-CLOCK-POLICY');
    const policy = loadRunTimeoutPolicy(file);
    if (policy.hqMax !== 2 || policy.defaultSec !== 300) {
      return { ok: false, diff: `C1: expected device policy max 2 and timeout 300; got ${JSON.stringify(policy)}` };
    }
    const free = admitLaneLaunch(policy, 'sensor', 'reflex', []);
    const full = admitLaneLaunch(policy, 'sensor', 'reflex', [
      { graphId: `first-${ctx.seed}`, live: true }, { graphId: `second-${ctx.seed}`, live: true },
    ]);
    if (free.ok !== true || full.ok !== false || !full.why.includes('run_concurrency.hq_max=2 reached')) {
      return { ok: false, diff: `U1: expected empty pool admitted and full pool refused; got ${JSON.stringify({ free, full })}` };
    }
    const previous = undoScenes.find(scene => scene.id === 'UNDO-MEASURE-WRITES-THE-RECORD');
    if (!previous) return { ok: false, diff: 'E1: existing undo measurement scene is missing' };
    const result = await previous.run(ctx);
    if (!result.ok) return { ok: false, diff: `E1: existing undo measurement failed: ${result.diff ?? result.reason ?? 'unknown'}` };
    ctx.recorder.event('undo.supervisors-device', { max: policy.hqMax, emptyAdmitted: free.ok, fullAdmitted: full.ok, undoPassed: result.ok });
    return { ok: true };
  },
}];
