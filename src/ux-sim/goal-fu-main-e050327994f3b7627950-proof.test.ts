import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-MAIN-E050327994F3B7627950-PROOF';
test('registered recovery scene verifies seed 1 and the historical negative control on both engines', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-main-e050327994f3b7627950-proof.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-e050327994f3b7627950-proof.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-main-e050327994f3b7627950-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-E050327994F3B7627950-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'priority-recovery-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'priority-recovery-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
