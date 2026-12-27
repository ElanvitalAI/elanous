import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('fleet landed expectation is exercised through the single supervisor scene owner', async () => {
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/cell-landed-sorts-its-other-prs.json', 'utf8'));
  expect(expected.entries['fleet/CELL-LANDED-SORTS-ITS-OTHER-PRS']).toEqual({
    expect: 'green', greenSince: 'CELL-LANDED-SORTS-ITS-OTHER-PRS',
    reason: 'Current git facts classify landed cell siblings without entering action doors; held siblings are recorded only.',
  });
  const root = mkdtempSync(join(tmpdir(), 'fleet-landed-owner-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'CELL-LANDED-SORTS-ITS-OTHER-PRS', stateRoot: root, runId: 'fleet-landed', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
