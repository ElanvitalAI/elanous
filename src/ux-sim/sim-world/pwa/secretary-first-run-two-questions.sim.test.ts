import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './secretary-first-run-two-questions.js';

for (const seed of [1, 2]) {
  test(`Bots home and secretary scene seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'secretary-first-run-'));
    try {
      const result = await simWorldScenarios[0]!.run({
        seed,
        universeRoot,
        world: 'pwa',
      scenarioId: 'BOTS-HOME-AND-SECRETARY-TOGETHER',
        engine: 'legacy',
        recorder: { event() {} },
      } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
