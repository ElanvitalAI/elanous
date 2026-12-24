import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseVmLeaseContention } from '../ux-sim/sim-world/ops/vm-lease-contention.js';

for (const first of ['extend', 'stop'] as const) {
  test(`${first} holds the ledger lock against the other operation in another process`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-lease-contention-'));
    try { await exerciseVmLeaseContention(root, first); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }, 40_000);
}
