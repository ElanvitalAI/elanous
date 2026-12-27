import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-main-types-af14b6c377e3-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-MAIN-TYPES-AF14B6C377E3-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-main-types-af14b6c377e3-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-main-types-af14b6c377e3-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-main-types-af14b6c377e3-proof.json';

test('registered cut worktree typecheck scene passes on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries['supervisors/GOAL-MAIN-TYPES-AF14B6C377E3-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'main-types-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'main-types-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
