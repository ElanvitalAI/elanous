import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered recovery proof runs the named test and conductor transitions', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-c74-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-C74D3D806C1E091463EB-PROOF';
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only,
      expectBaseFile: null, runId: 'fu-main-c74-proof', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
      [only, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 420_000);
