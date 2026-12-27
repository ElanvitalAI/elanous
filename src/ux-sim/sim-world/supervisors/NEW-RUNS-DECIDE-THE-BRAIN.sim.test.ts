import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './NEW-RUNS-DECIDE-THE-BRAIN.js';

test('supervisors/NEW-RUNS-DECIDE-THE-BRAIN sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/NEW-RUNS-DECIDE-THE-BRAIN.yaml'), 'utf8');
  expect(pack).toContain('id: NEW-RUNS-DECIDE-THE-BRAIN');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/NEW-RUNS-DECIDE-THE-BRAIN.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/NEW-RUNS-DECIDE-THE-BRAIN']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['NEW-RUNS-DECIDE-THE-BRAIN']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-new-runs-decide-the-brain-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = {
        world: 'supervisors', scenarioId: 'NEW-RUNS-DECIDE-THE-BRAIN', seed, engine: 'graph',
        universeRoot: join(universeRoot, String(seed)), recorder: { event: () => {} }, random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
