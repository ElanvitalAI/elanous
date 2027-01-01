import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotPolicy } from '../../res-graphs/spot-workers.js';
import { resetOpsValuesMemo, setOpsValue } from './live.js';

test('spot leave values go through the ledger to the split policy reader', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-leave-ops-'));
  try {
    const key = 'guardian-spot-workers/fleet.yaml#fleet.leave.';
    // source: #66849 — exercise all four separately registered spot leave values.
    for (const [field, value] of [['idle_h', '4'], ['life_h', '5'], ['per_h', '3'], ['keep', '6']]) {
      const result = await setOpsValue({ key: key + field, value, by: 'GUARDIAN', why: 'test split policy' }, { stateRoot: root });
      expect(result.ok).toBe(true);
    }
    expect(loadSpotPolicy(undefined, root).fleet.leave).toEqual({ idleH: 4, lifeH: 5, perH: 3, keep: 6 });
    const old = await setOpsValue({ key: 'guardian-spot-workers.yaml#fleet.leave.idle_h', value: '4', by: 'GUARDIAN', why: 'test wrong file' }, { stateRoot: root });
    expect(old.ok).toBe(false);
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
});
