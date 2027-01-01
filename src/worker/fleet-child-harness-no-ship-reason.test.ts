import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRepair } from '../ux-sim/sim-world/supervisors/repair-no-ship-fixture.js';

for (const mode of ['blocked', 'ship-error'] as const) {
  test(mode === 'blocked' ? 'blocked repair preserves its distinct blocker and nothing to ship' : 'done repair is blocked with the shipping error', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-no-ship-'));
    try {
      const result = await runRepair(root, mode);
      expect(result.state).toBe('blocked');
      if (mode === 'blocked') {
        expect(result.reason).toContain('distinct-blocker');
        expect(result.reason).toContain('nothing to ship');
      } else expect(result.reason).toContain('ship-to-hq failed: shipping disk unavailable');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
