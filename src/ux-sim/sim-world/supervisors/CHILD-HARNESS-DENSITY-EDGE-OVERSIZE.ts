import { equal } from 'node:assert/strict';
import { admitChildHarness, loadDensityPolicy, type GuardianHostView } from '../../../child-harness/density-governor.js';
import type { SimWorldScenario } from '../types.js';

// L2 edge: one request larger than usable RAM, and an empty pressure wave.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-DENSITY-EDGE-OVERSIZE',
  title: 'An oversized child waits; an empty wave admits nothing',
  async run() {
    const policy = loadDensityPolicy();
    const view: GuardianHostView = {
      hostId: 'sim-host',
      totalRamMb: 16 * 1024,
      freeRamMb: 16 * 1024,
      cpus: 8,
      load1: 0,
      childSamples: [{ rssMb: 2400, cpu: 1 }],
    };
    const usable = Math.min(view.totalRamMb - policy.osReserveMb, view.freeRamMb);
    const repairOn = true;
    const wave = admitChildHarness(view, [
      { id: 'fits', rssMb: 2400 },
      { id: 'huge', rssMb: usable + 1 },
    ], policy, repairOn);
    equal(wave.admitted, 1);
    equal(wave.waiting, 1);
    equal(wave.admittedIndexes[0], 0);
    equal(wave.waitingIndexes[0], 1);
    const empty = admitChildHarness(view, [], policy, true);
    equal(empty.admitted, 0);
    equal(empty.reason, 'empty');
    const crowd = Array.from({ length: 8 }, (_, i) => ({ id: `c-${i}`, rssMb: 2400 }));
    const onCrowd = admitChildHarness(view, crowd, policy, repairOn);
    const off = admitChildHarness(view, crowd, policy, false);
    if (off.admitted !== crowd.length || off.admitted <= onCrowd.admitted) {
      return { ok: false, reason: 'repair-off-control', diff: `off ${off.admitted} on ${onCrowd.admitted}` };
    }
    return { ok: true };
  },
}];
