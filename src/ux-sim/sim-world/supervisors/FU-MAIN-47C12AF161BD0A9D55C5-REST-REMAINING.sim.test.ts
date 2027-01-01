import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('FU-MAIN-47C12AF161BD0A9D55C5-REST-REMAINING proof scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-47c12af161bd0a9d55c5-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'FU-MAIN-47C12AF161BD0A9D55C5-REST-REMAINING';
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
}, 60_000);
