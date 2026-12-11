import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runSimWorlds } from '../kernel.js';

test('STOP-DOOR-CROSS-PROCESS is registered green in standalone pack & expect shard', () => {
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/packs/worker/stop-door-cross-process.yaml'), 'utf8')) as {
    world: string; scenarios: { id: string }[];
  };
  const exp = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/worker/stop-door-cross-process.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(pack.world).toBe('worker');
  expect(pack.scenarios.map((s) => s.id)).toEqual(['STOP-DOOR-CROSS-PROCESS']);
  expect(exp.entries['worker/STOP-DOOR-CROSS-PROCESS']?.expect).toBe('green');
});

test('worker/STOP-DOOR-CROSS-PROCESS passes seeds 1-5 on legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-stop-xproc-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'worker', seed, engine: 'both', only: 'STOP-DOOR-CROSS-PROCESS',
        stateRoot: root, runId: `stop-xproc-s${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'STOP-DOOR-CROSS-PROCESS@graph:pass', 'STOP-DOOR-CROSS-PROCESS@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
