import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, splitModuleReferences, testNames } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';

test('the split is read by the names of its tests and by its imports', () => {
  expect(testNames(`describe('a · b', () => {\n  test("one's", () => {});\n  test('two', async () => {});\n});\n// test('not code', x)`)).toEqual(['a · b', "one's", 'two']);
  expect(splitModuleReferences(`import './elan-sim.cli.test.js';\nimport x from "./elan-sim.worlds.test.js";\nimport '../other.js';`)).toEqual(['elan-sim.cli.test.ts', 'elan-sim.worlds.test.ts']);
});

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
