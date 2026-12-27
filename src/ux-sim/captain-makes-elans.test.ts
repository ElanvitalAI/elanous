import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('the captain contract scene is discoverable and runs through the fleet kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-contract-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'legacy', only: 'CAPTAIN-MAKES-ELANS', stateRoot: root, runId: 'captain-contract', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
