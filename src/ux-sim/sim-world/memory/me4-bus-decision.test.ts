import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scene of ['ME4-BUS-DECISION-SURVIVES', 'ME4-BUS-SAME-DECISION-TWICE']) {
  test(`${scene}: actual memory simulation`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'me4-bus-'));
    try {
      const result = await runSimWorlds({ worldId: 'memory', seed: 1, engine: 'legacy', only: scene,
        expectBaseFile: null, stateRoot: root, runId: 'me4', isolate: 'inline' });
      console.log(JSON.stringify(result.scenarios));
      expect(result.scenarios).toHaveLength(1);
      expect(result.scenarios[0]).toMatchObject({ scenario: scene, actual: 'pass' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
