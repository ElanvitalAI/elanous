import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './secretary-first-run-two-questions.js';

for (const scenario of simWorldScenarios) for (const seed of [1, 2]) {
  test(`${scenario.id} scene seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'secretary-first-run-'));
    try {
      const result = await scenario.run({
        seed,
        universeRoot,
        world: 'pwa',
        scenarioId: scenario.id,
        engine: 'legacy',
        recorder: { event() {} },
      } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
