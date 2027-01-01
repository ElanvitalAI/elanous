import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('FU-MAIN-F4C4125490A1DD07A64D-REST-REMAINING proof scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-f4c4125490a1dd07a64d-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'FU-MAIN-F4C4125490A1DD07A64D-REST-REMAINING';
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: id,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
