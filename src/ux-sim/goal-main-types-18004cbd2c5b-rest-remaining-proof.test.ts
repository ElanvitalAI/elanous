import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './sim-world/supervisors/main-types-18004cbd2c5b-rest-remaining.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'MAIN-TYPES-18004CBD2C5B-REST-REMAINING';
const modulePath = 'src/ux-sim/sim-world/supervisors/main-types-18004cbd2c5b-rest-remaining.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/main-types-18004cbd2c5b-rest-remaining.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/main-types-18004cbd2c5b-rest-remaining.json';

test('main type repair proof is registered and green on the graph engine', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`]).toEqual({
    expect: 'green',
    greenSince: '2026-12-26',
    reason: 'Partial evidence: existing repaired paths and synthetic unrelated failures are checked; the delivered proof remains runnable, its three files typecheck with real dependencies, and the full original diagnostic inventory is unavailable.',
  });
  const stateRoot = mkdtempSync(`${tmpdir()}/main-types-18004-proof-`);
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'main-types-18004-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);

test('main type repair inputs contain no merge-conflict markers', () => {
  const source = readFileSync(modulePath, 'utf8');
  const table = readFileSync(expectPath, 'utf8');
  expect(source).not.toMatch(/^(?:<<<<<<<|=======|>>>>>>>)/m);
  expect(table).not.toMatch(/^(?:<<<<<<<|=======|>>>>>>>)/m);
  expect(() => JSON.parse(table)).not.toThrow();
});
