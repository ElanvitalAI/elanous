import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';

const id = 'FU-MAIN-9D9F8E91B056955C1E65-REST-REMAINING';
test('registered hand-disk hygiene scene runs in both engines', async () => {
  expect(loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds')).scenarios.filter((row) => row.id === id)).toHaveLength(1);
  const stateRoot = mkdtempSync(join(tmpdir(), 'hand-disk-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: 'hand-disk-hygiene',
      stateRoot,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);
