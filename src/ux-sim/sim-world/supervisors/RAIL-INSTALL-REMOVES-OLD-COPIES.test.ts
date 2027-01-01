import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RAIL-INSTALL-REMOVES-OLD-COPIES.js';

setDefaultTimeout(60_000);

test('release installation prunes old unused copies and pins blind and rollback edges', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-install-scene-'));
  const events: string[] = [];
  try {
    expect(simWorldScenarios.map(s => s.id)).toEqual([
      'RAIL-INSTALL-REMOVES-OLD-COPIES', 'RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND', 'RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK',
    ]);
    for (const scenario of simWorldScenarios) {
      const ctx = { universeRoot: join(root, scenario.id), recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(ctx)).toEqual({ ok: true });
    }
    expect(events).toEqual(['install.cleanup', 'install.cleanup', 'install.cleanup']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real supervisors pack has one owner for each cleanup scene', () => {
  const scenes = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios;
  expect(scenes.filter(scene => scene.id.startsWith('RAIL-INSTALL-REMOVES-OLD-COPIES')).map(scene => [scene.id, scene.module]).sort()).toEqual([
    ['RAIL-INSTALL-REMOVES-OLD-COPIES', 'src/ux-sim/sim-world/supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES.ts'],
    ['RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND', 'src/ux-sim/sim-world/supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND.ts'],
    ['RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK', 'src/ux-sim/sim-world/supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK.ts'],
  ]);
});

test('each installation cleanup scene has a green expectation', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/__lint_fragments_only__.json'));
  expect(table.entries['supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES']?.expect).toBe('green');
  expect(table.entries['supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES-BLIND']?.expect).toBe('green');
  expect(table.entries['supervisors/RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK']?.expect).toBe('green');
});
