import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the shipped batch runner, substituting only the fleet boundary so its actual spawn request is visible.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48554',
  title: 'Spot batch preserves non-capsule workers and refuses unowned code capsules',
  async run() {
    const launch = async (kind: 'subagent' | 'child-harness') => {
      const requests: string[] = [];
      const fleet: RunFleetBatchInput['fleet'] = {
        async spawn(req) { requests.push(`${req.target}:${req.goal}`); return { ok: true, workerId: 'worker-1', driver: 'child-harness', selection: null }; },
        async collect() { return { workerId: 'worker-1', state: 'done', final: true, result: { ok: true, summary: 'completed' }, tail: null, cleanup: { salvaged: [], removed: [], left: [] } }; },
        async stop() { return { ok: true, detail: 'stopped' }; },
      };
      const result = await runFleetBatch({
        goals: [{ id: 'ordinary', goal: 'ordinary work' }], kind, fleet,
        host: { hostname: 'spot-test', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
        hqHost: 'hq-box', hqIdentity: 'other', byHost: {}, policy: loadFleetBatchPolicy(),
        spotHost: h => h === 'spot-test', sleep: async () => {},
      });
      return { state: result.envelopes[0]?.state, requests };
    };
    const other = await launch('subagent');
    const capsule = await launch('child-harness');
    const failures: string[] = [];
    const expectedOther = JSON.stringify({ state: 'done', requests: ['subagent:ordinary work'] });
    const expectedCapsule = JSON.stringify({ state: 'refused', requests: [] });
    if (JSON.stringify(other) !== expectedOther) failures.push(`C1: spot subagent expected ${expectedOther}, observed ${JSON.stringify(other)}`);
    if (JSON.stringify(other) !== expectedOther || JSON.stringify(capsule) !== expectedCapsule)
      failures.push(`E1: spot subagent and child-harness expected ${expectedOther} / ${expectedCapsule}, observed ${JSON.stringify(other)} / ${JSON.stringify(capsule)}`);
    if (JSON.stringify(other) !== expectedOther || JSON.stringify(capsule) !== expectedCapsule)
      failures.push(`U1: runFleetBatch expected ${expectedOther} / ${expectedCapsule}, observed ${JSON.stringify(other)} / ${JSON.stringify(capsule)}`);
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
