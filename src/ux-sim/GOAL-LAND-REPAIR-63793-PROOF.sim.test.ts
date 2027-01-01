import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-recovery-cb86c6d604486c5b3446-7987-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-FU-RECOVERY-CB86C6D604486C5B3446-7987-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-fu-recovery-cb86c6d604486c5b3446-7987-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-fu-recovery-cb86c6d604486c5b3446-7987-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-fu-recovery-cb86c6d604486c5b3446-7987-proof.json';

test('land repair 63793 proof is registered and green on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`]).toEqual({
    expect: 'green',
    greenSince: '2026-12-30',
    reason: 'Keep completed work and arrange missing proof scene on missing-proof-evidence triage (FU-RECOVERY-CB86C6D604486C5B3446-7987).',
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-63793-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-63793-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
