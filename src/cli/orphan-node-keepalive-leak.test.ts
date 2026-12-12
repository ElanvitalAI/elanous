import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeFleetOwnerExit, probeKeepalive } from '../ux-sim/sim-world/supervisors/orphan-node-keepalive-leak.js';

for (const timedOut of [false, true]) {
  test.skipIf(process.platform === 'win32')(`owned Node keepalive exits when bounded command ${timedOut ? 'times out' : 'exits'}`, async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'orphan-node-test-'));
    try {
      expect(await probeKeepalive(configDir, timedOut)).toEqual({
        spawned: true,
        alive: false,
        code: timedOut ? null : 0,
        timedOut,
      });
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });
}

test.skipIf(process.platform === 'win32')('fleet Node fixtures exit when the test owner disappears', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'fleet-node-test-'));
  try {
    expect(await probeFleetOwnerExit(configDir)).toEqual({ ownerExit: 0, spawned: 2, ownersLeft: 0 });
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});
