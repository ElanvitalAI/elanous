import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('guest question repair and taken-down visibility coexist through the door', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-62845-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-62845-PROOF', expectBaseFile: null, runId: 'land-62845', stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ engine, expected, actual, verdict }) => [engine, expected, actual, verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
