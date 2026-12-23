import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-SPOT-MISSION-PAD-PROOF',
  title: 'A mission pad requires a measured GitHub login or HQ harvest path',
  async run(ctx) {
    const now = Date.now();
    const fact = missionFact(crypto.randomUUID(), now);
    const door = (login: boolean, harvest: boolean, missing?: string) => {
      const passed = [
        ...fact.readiness!.passed!.filter(id => id !== 'gh_auth' && id !== 'hq_harvest' && id !== missing),
        ...(login ? ['gh_auth'] : []),
        ...(harvest ? ['hq_harvest'] : []),
      ];
      const readiness = { ...fact.readiness!, passed };
      return missionPad({ ...fact, readiness, capability: healMeasurements(readiness, null) }, false, null, now).door;
    };
    const got = { login: door(true, false), harvest: door(false, true), neither: door(false, false), missingMirror: door(false, true, 'codex_mirror') };
    const want = { login: 'native', harvest: 'native', neither: 'none', missingMirror: 'none' };
    ctx.recorder.event('mission-pad-readiness', got);
    return JSON.stringify(got) === JSON.stringify(want)
      ? { ok: true }
      : { ok: false, reason: 'The mission pad did not enforce measured shipping and mission readiness', diff: JSON.stringify({ got, want }) };
  },
}];
