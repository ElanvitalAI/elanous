import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-MAIN-53B1998BB9E173B18BE3-PROOF';
test('registered Higgsfield recovery scene runs on both engines with historical negative control', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-main-53b1998bb9e173b18be3-proof.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-53b1998bb9e173b18be3-proof.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-main-53b1998bb9e173b18be3-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-53B1998BB9E173B18BE3-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'higgsfield-recovery-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'higgsfield-recovery', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180000);
