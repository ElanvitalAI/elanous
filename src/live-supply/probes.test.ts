import { expect, test } from 'bun:test';
import { createSupplyProbes } from './probes.js';

test('pool and parent samples retain unknown measurements rather than inventing free capacity', async () => {
  const probes = createSupplyProbes({
    podPoolSpec: () => 'pool-msb1@msb1:4',
    parentHosts: () => [{ host: 'msb1', cwd: '/repo', approvalCapacity: 3 }],
    readCost: () => ({ used: null, limit: null, currency: null }),
    readHostCredentials: () => ({ hosts: [] }),
    occupancy: () => ({ 'pool-msb1': { occupied: null, reason: 'api-unavailable' } }),
    parentCapacity: () => null,
  });
  expect(await probes.pool()).toEqual({ members: [{ context: 'pool-msb1', occupied: null, capacity: 4 }] });
  expect(await probes.parentHosts()).toEqual({ hosts: [{ host: 'msb1', approvalCapacity: 3, active: null, headroom: null }] });
});
