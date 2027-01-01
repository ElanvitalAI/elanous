import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('diverged gate and comparison failure stay distinct in the registered scene', async () => {
  const id = 'GOAL-LAND-REPAIR-64995-PROOF';
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-64995-proof.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64995-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64995
}, 120_000);
