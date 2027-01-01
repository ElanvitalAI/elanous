import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/core-findings-other-5-rest-e1.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'CORE-FINDINGS-OTHER-5-REST-E1';
const modulePath = 'src/ux-sim/sim-world/supervisors/core-findings-other-5-rest-e1.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/core-findings-other-5-rest-e1.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/core-findings-other-5-rest-e1.json';

test('land repair proof is registered, tests-only, and green on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`]).toEqual({
    expect: 'green',
    greenSince: `2026-12-26 ${id}`,
    reason: 'Changes: tests only — reruns existing liaison-map ownership and TRAIN-MANAGER action-door checks; no production behavior or action path is added. Existing liaison and landing door scenes remain enforced, including foreign door refusal at both sender gates.',
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58137-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-58137-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
