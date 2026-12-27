import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-main-9f12f3a86d7bfcb6c91a-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-MAIN-9F12F3A86D7BFCB6C91A-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-fu-main-9f12f3a86d7bfcb6c91a-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-9f12f3a86d7bfcb6c91a-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-9f12f3a86d7bfcb6c91a-proof.json';

test('registered hand-back typecheck scene passes on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-9F12F3A86D7BFCB6C91A-PROOF'].expect).toBe('green');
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
}, 360000);
