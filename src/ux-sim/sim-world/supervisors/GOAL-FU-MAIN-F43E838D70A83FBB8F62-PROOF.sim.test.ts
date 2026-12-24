import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('judge facts recovery runs the fixed and repair-removed tests through the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-f43-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-F43E838D70A83FBB8F62-PROOF';
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only,
      expectBaseFile: null, runId: 'fu-main-f43-proof', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict, diffFirstLine }) => [scenario, engine, expected, actual, verdict, diffFirstLine])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass', null],
      [only, 'graph', 'green', 'pass', 'pass', null],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
