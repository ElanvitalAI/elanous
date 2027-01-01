import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #64143 repair proof runs through the real scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-64143-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'legacy',
      only: 'GOAL-LAND-REPAIR-64143-PROOF',
      expectBaseFile: null,
      runId: 'land-repair-64143',
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map(s => [s.scenario, s.expected, s.actual, s.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-64143-PROOF', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30000);
