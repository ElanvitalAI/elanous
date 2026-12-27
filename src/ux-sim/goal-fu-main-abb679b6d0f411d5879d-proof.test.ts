import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-main-abb679b6d0f411d5879d-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-MAIN-ABB679B6D0F411D5879D-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-fu-main-abb679b6d0f411d5879d-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-abb679b6d0f411d5879d-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-abb679b6d0f411d5879d-proof.json';

test('registered recovery proof runs the train reader scenario', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-abb-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      stateRoot, runId: 'fu-main-abb-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
