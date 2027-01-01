import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'WINGRID-LEFT-CLONES-ARE-FOUND';

test('desktop clone scene is registered and green for seeds 1..3', async () => {
  const pack = Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/desktop/${id}.yaml`, 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'desktop', scenarios: [{ id, module: `src/ux-sim/sim-world/desktop/${id}.ts`, packages: ['apps/desktop'] }] });
  const table = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/desktop/${id}.json`, 'utf8'));
  expect(table.entries[`desktop/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'wingrid-left-clones-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'desktop', seed, engine: 'both', only: id, stateRoot: root, runId: `left-clones-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
