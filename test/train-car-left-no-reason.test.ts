import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`train car departure reasons survive the ${engine} entrypoint`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'train-car-left-reason-'));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors', only: 'TRAIN-CAR-LEFT-NO-REASON', stateRoot: root,
        runId: 'proof', seed: 1, engine, isolate: 'inline', expectBaseFile: null,
      });
      expect(result.scenarios).toMatchObject([{ scenario: 'TRAIN-CAR-LEFT-NO-REASON', actual: 'pass', verdict: 'pass' }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
}
