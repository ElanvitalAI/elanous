import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('W11 redelivery scene runs through both simulator engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'weave-redelivery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 2, engine: 'both',
      only: 'FU-MAIN-949325F66660A8A91DB9-REST-REMAINING', expectBaseFile: null,
      runId: 'weave-redelivery', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
