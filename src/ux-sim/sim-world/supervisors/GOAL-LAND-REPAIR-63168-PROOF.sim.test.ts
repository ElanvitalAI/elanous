import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('butler tick publishes the simulated transition through the supervisor scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-63168-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63168-PROOF',
      seed: 1, engine: 'both', stateRoot, runId: 'land-repair-63168', packRoot,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-63168-PROOF.json'),
      expectBaseFile: null, isolate: 'inline' });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
