import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3.js';

for (const seed of [1, 2]) {
  test(`OPEN-FINDINGS-CLOSED-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3 seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'open-findings-plugin-w3-'));
    try {
      const result = await simWorldScenarios[0]!.run({
        seed,
        universeRoot,
        world: 'pwa',
        scenarioId: 'OPEN-FINDINGS-CLOSED-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
        engine: 'legacy',
        recorder: { event() {} },
      } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
