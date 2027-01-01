import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN.js';

const id = 'FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN';
const modulePath = 'src/ux-sim/sim-world/supervisors/FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN.ts';
const packPath = join(SIM_WORLD_PACK_ROOT, 'packs/supervisors/FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN.yaml');
const expectPath = join(SIM_WORLD_PACK_ROOT, 'expect/supervisors.json');

const run = (stateRoot: string, runId: string, seed: number) => runSimWorlds({
  stateRoot,
  runId,
  worldId: 'supervisors',
  only: id,
  seed,
  engine: 'both',
  isolate: 'inline',
  expectBaseFile: null,
});

test('supervisors/FU-MAIN-C263C56747BF36F6ADC5-REST-OPEN is registered and passes both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');

  const root = mkdtempSync(join(tmpdir(), 'fu-main-c263c56747bf36f6adc5-'));
  try {
    const result = await run(root, 'fu-main-c263c56747bf36f6adc5', 1);
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: .rules/30-harness/testing-gates.md
}, 120_000);
