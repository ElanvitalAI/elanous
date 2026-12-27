import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PR-REBUILD-RETRY-TARGET-PATHS.js';

setDefaultTimeout(120_000);

test('land/PR-REBUILD-RETRY-TARGET-PATHS pack and expect table are wired and green', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/land/PR-REBUILD-RETRY-TARGET-PATHS.yaml'), 'utf8')) as {
    world: string; scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('land');
  expect(pack.scenarios).toEqual([{ id: 'PR-REBUILD-RETRY-TARGET-PATHS', module: 'src/ux-sim/sim-world/land/PR-REBUILD-RETRY-TARGET-PATHS.ts' }]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/land/PR-REBUILD-RETRY-TARGET-PATHS.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['land/PR-REBUILD-RETRY-TARGET-PATHS']?.expect).toBe('green');
});

test('land/PR-REBUILD-RETRY-TARGET-PATHS passes (target paths ≥ 1 · requeue on backoff · cap · no duplicate)', async () => {
  const scenario = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-retry-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx: SimWorldScenarioContext = {
      world: 'land', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot: root,
      recorder: {
        ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: scenario.id, seed: 1, engine: 'legacy' }),
        event: (name, data) => events.push({ name, data }),
      },
      random: () => 0.5,
      device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.name)).toEqual(['repair-lane.rebuild-retry']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
