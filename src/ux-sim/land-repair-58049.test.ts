import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('clash follow-up preserves both main exports and the PR simple use', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58049-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'CLASH-FOLLOW-UP-ON-THE-SERVER', seed: 1, engine: 'both', stateRoot, runId: 'land-repair-58049', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
