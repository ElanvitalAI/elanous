import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeHandoff } from '../../ux-sim/sim-world/nexus/nexus-upgrade-handoff.js';

test('only a ready successor can take admission, while the incumbent drains its reserved work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-upgrade-handoff-'));
  try {
    const observed = await observeHandoff(root, 'upgrade', 0);
    expect(observed.admittedWithReservations).toEqual([101]);
    expect(observed.drained).toBe(101);
    expect(observed.exitCode).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
