import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/PROMISE-KEPT-FORGE-BRANCHES-PROVEN.js';

const id = 'PROMISE-KEPT-FORGE-BRANCHES-PROVEN';

test('promise-kept forge branches proves current main and the way back on seeds 1..3', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), `promise-kept-forge-${seed}-`));
    try {
      const result = await runSimWorlds({ stateRoot: root, runId: `promise-kept-forge-${seed}`, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      if (!result.ok) console.log(JSON.stringify(result, null, 2));
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 120_000);
