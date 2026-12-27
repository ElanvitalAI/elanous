import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './FINDING-REPAIR-RTCU-VM-RESULT-ONLY-IMPORT.js';

test('finding repairs through shipped script and import entries, seeds 1..3', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'finding-import-'));
  const recorder = createTestRecorder(() => {});
  try {
    for (const seed of [1, 2, 3]) {
      const scenario = simWorldScenarios[0]!;
      expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed,
        universeRoot, random: () => 0, device: () => { throw Error('No device'); },
        readProduct: productReader(import.meta.dir + '/../../../..', recorder, new Set()), recorder })).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
