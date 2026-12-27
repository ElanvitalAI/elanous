import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const scene = 'GOAL-FU-MAIN-67923A9F39E5A46D9AC6-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/goal-fu-main-67923a9f39e5a46d9ac6-proof.json');

test('registered recovery proof runs the original scenario and detects removal of the repair', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-67923a9f39e5a46d9ac6-proof.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fork-recovery-test-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'graph', stateRoot: root,
      packRoot, runId: 'proof', expectFile, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ scenario, actual, verdict }) => ({ scenario, actual, verdict }))).toEqual([
      { scenario: scene, actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
