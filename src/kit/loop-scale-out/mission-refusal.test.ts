import { expect, test } from 'bun:test';
import { createLiveCapsuleDoorRunner } from './capsule-executor.js';
import type { LeasedCapsule } from './index.js';

const lease: LeasedCapsule = {
  capsuleId: 'capsule-1', workerId: 'worker-1', paneId: 'pane-1', shardKey: 'CELL@1', generation: 1,
  host: 'worker-a', item: { id: 'CELL@1', kind: 'generic', cell: 'CELL', head: '1', enqueuedAtMs: 0, estDurationMs: 1, estCostUsd: 0 },
  startedAtMs: 0, leaseExpiresAtMs: 1000,
};

test('mission refusal preserves its diagnostic before trailing output', async () => {
  const outcome = await createLiveCapsuleDoorRunner().run({ lease, signal: new AbortController().signal,
    invocation: { door: 'mission-hand', host: 'worker-a', workKind: 'generic', command: process.execPath,
      args: ['-e', "console.error('refused: contract missing'); console.error('help one'); console.error('help two'); process.exit(1)"] } });
  expect(outcome.ok).toBe(false);
  expect(outcome.diagnostic).toBe('refused: contract missing\nhelp one\nhelp two');
});
