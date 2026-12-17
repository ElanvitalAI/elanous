import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerRoleWave } from '../ux-sim/sim-world/els/els-update-all-ledger-role.js';

for (const withPeer of [false, true]) {
  test(`update-all skips a gate-only declaration once ${withPeer ? 'and migrates the ELS peer' : 'without restarting anything'}`, async () => {
    const root = mkdtempSync(join('/tmp', 'els-ledger-role-'));
    try {
      expect(await ledgerRoleWave(root, withPeer)).toEqual({
        rc: 0, skips: ['| gate-vm:* |  | unknown | skipped | no els url |'], restarts: [],
        contacted: withPeer ? ['peer'] : [], updates: withPeer ? ['peer'] : [], migrated: withPeer,
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
