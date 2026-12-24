// A real lifecycle owner, killed by the scene while its external provision door is blocked.
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

const root = process.argv[2]!;
const host = { host: 'worker', paid: true, preemptible: false, paidApproved: true, hq: false, roles: [],
  health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' } as unknown as HostFact;
const doors: MachineDoors = {
  async provision() {
    console.log('CLAIM-HELD');
    await Bun.sleep(60_000); // Bound the fake external door; the parent normally kills this owner first.
    throw Error('Claim owner should have been killed before provision timed out.');
  },
  async join() {}, async verify() { return true; }, live() {}, withdraw() {}, busy() { return false; },
  retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
};
await machineLifecycle(root, host, { measuredAt: new Date(6).toISOString(), diskPercent: 96, outcome: 'ready' }, doors);
