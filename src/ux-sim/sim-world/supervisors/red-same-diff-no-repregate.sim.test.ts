import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './red-same-diff-no-repregate.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`supervisors/RED-SAME-DIFF-NO-REPREGATE seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-same-diff-'));
    try {
      const ctx = {
        world: 'supervisors', scenarioId: 'RED-SAME-DIFF-NO-REPREGATE', seed, engine: 'graph',
        universeRoot, recorder: { event: () => {} },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
