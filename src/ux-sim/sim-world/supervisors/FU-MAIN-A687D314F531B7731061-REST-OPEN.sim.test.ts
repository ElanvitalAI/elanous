import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('replaced approval cause is proven through both simulation engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'replaced-approval-scene-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'FU-MAIN-A687D314F531B7731061-REST-OPEN';
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
