import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios as spotIdleCountsUnion } from './SPOT-IDLE-COUNTS-UNION.js';
import { simWorldScenarios as spotKeyBackends } from './SPOT-KEY-BACKENDS.js';

for (const scenario of [...spotIdleCountsUnion, ...spotKeyBackends]) {
  test(`supervisors/${scenario.id}`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-${scenario.id}-`));
    try {
      const result = await scenario.run({
        world: 'supervisors',
        universeRoot: root,
        scenarioId: scenario.id,
        seed: 1,
        engine: 'legacy',
        random: () => 0,
        device: () => { throw new Error('unexpected device'); },
        recorder: { event() {} } as never,
        readProduct: () => { throw new Error('Unexpected product read'); },
      });
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
