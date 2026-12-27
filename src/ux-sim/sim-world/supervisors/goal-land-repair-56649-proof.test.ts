import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered land repair scene passes its checked-in contract on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-56649-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-56649-PROOF', stateRoot: root,
      runId: 'proof', engine: 'both', seed: 1, expectBaseFile: resolve('src/ux-sim/worlds/expect/supervisors/goal-land-repair-56649-proof.json'), isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
