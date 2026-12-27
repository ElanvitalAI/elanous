import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-REBUILD-GOES-TO-THE-FLEET.js';

setDefaultTimeout(120_000);
const id = 'OPEN-FINDINGS-CLOSED-REBUILD-GOES-TO-THE-FLEET';
test('pack and green expectation are registered', () => {
  const pack = parse(readFileSync(join(import.meta.dir, `../../worlds/packs/land/${id}.yaml`), 'utf8'));
  expect(pack.scenarios).toEqual([{ id, module: `src/ux-sim/sim-world/land/${id}.ts` }]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, `../../worlds/expect/land/${id}.json`), 'utf8'));
  expect(table.entries[`land/${id}`].expect).toBe('green');
});
for (const seed of [1, 2]) test(`repair CLI uses verified sweep landing (seed ${seed})`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sweep-landing-'));
  try {
    const scenario = simWorldScenarios[0]!;
    const ctx: SimWorldScenarioContext = {
      world: 'land', scenarioId: id, seed, engine: 'legacy', universeRoot: root,
      recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: id, seed, engine: 'legacy' }),
      random: () => 0.5, device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
