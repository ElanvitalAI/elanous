import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('PR 67331 proof runs the repaired release notes path on both simulation engines', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/cause-elsewhere-8fc685f81c.yaml', 'utf8')) as {
    scenarios: Array<{ id: string; module: string }>;
  };
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/cause-elsewhere-8fc685f81c.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(pack.scenarios).toContainEqual({
    id: 'GOAL-LAND-REPAIR-67331-PROOF',
    module: 'src/ux-sim/sim-world/supervisors/cause-elsewhere-8fc685f81c.ts',
  });
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-67331-PROOF']?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-67331-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'land-repair-67331',
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-67331-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #67331
}, 120_000);
