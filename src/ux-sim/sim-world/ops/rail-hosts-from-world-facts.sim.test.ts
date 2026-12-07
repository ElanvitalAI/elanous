import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('RAIL-HOSTS-FROM-WORLD-FACTS-1 done-when', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-rail-world-`);
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'RAIL-HOSTS-FROM-WORLD-FACTS-1', seed: 1, engine: 'legacy',
      stateRoot: root, runId: 'rail-world-hosts', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['RAIL-HOSTS-FROM-WORLD-FACTS-1', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
