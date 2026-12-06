// SIM-WORLD supervisors test for SUP-GRAPH-VOCAB-DYNAMIC-REGISTER (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './graph-vocab-dynamic-register.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SUP-GRAPH-VOCAB-DYNAMIC-REGISTER sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-GRAPH-VOCAB-DYNAMIC-REGISTER']);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-GRAPH-VOCAB-DYNAMIC-REGISTER']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `graph-vocab-sim-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-GRAPH-VOCAB-DYNAMIC-REGISTER',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `graph-vocab-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios.map((row) => row.engine).sort()).toEqual(['graph', 'legacy']);
        expect(JSON.parse(readFileSync(result.summaryPath, 'utf8')).scenarios).toEqual(result.scenarios);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({
            scenario: 'SUP-GRAPH-VOCAB-DYNAMIC-REGISTER',
            expected: 'green',
            actual: 'pass',
            verdict: 'pass',
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000); // Source: smart-merge-v2.test.ts allowance for inline runs on loaded gate hosts.
  }
});
