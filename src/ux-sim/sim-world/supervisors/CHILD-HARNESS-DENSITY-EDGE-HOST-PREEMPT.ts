import { equal } from 'node:assert/strict';
import { admitChildHarness, loadDensityPolicy, type GuardianHostView } from '../../../child-harness/density-governor.js';
import type { SimWorldScenario } from '../types.js';

// L2 edge: host loss / preempt. Synthetic event sets preempted on the guardian view at the admit door.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-DENSITY-EDGE-HOST-PREEMPT',
  title: 'A preempted host admits no child-harness capsule; every request waits',
  async run() {
    const policy = loadDensityPolicy();
    const view: GuardianHostView = {
      hostId: 'sim-host',
      totalRamMb: 16 * 1024,
      freeRamMb: 16 * 1024,
      cpus: 8,
      load1: 0,
      preempted: true,
      childSamples: [{ rssMb: 2400, cpu: 1 }],
    };
    const asks = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const repairOn = true;
    const held = admitChildHarness(view, asks, policy, repairOn);
    equal(held.admitted, 0);
    equal(held.waiting, asks.length);
    equal(held.reason, 'preempted');
    const off = admitChildHarness(view, asks, policy, false);
    if (off.reason === 'preempted' || off.admitted !== asks.length) {
      return { ok: false, reason: 'repair-off-control', diff: JSON.stringify(off) };
    }
    return { ok: true };
  },
}];
