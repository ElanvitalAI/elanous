import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('conditional interview cards work through both supervisors engines', async () => {
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-65499-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-LAND-REPAIR-65499-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65499-sim-'));
  try {
    // source: #65499 — fixed seed keeps the proof reproducible.
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-65499-PROOF', stateRoot: root, runId: 'land-repair-65499', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['legacy', 'pass', null, null], ['graph', 'pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #65499 — simulation exercises both engines.
}, 120000);
