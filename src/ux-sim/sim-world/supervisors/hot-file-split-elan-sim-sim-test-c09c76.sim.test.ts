import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`BRD split scenes pass through the real tick door (${engine})`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'brd-split-'));
    try {
      const ctx = { world: 'supervisors', scenarioId: 'HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76', seed: 1, engine, universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000);
}
