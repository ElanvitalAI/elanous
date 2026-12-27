import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GEMINI-KEEPS-ITS-SUBAGENTS.js';

test('supervisors/GEMINI-KEEPS-ITS-SUBAGENTS sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GEMINI-KEEPS-ITS-SUBAGENTS.yaml'), 'utf8');
  expect(pack).toContain('id: GEMINI-KEEPS-ITS-SUBAGENTS');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GEMINI-KEEPS-ITS-SUBAGENTS.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GEMINI-KEEPS-ITS-SUBAGENTS']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GEMINI-KEEPS-ITS-SUBAGENTS']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-gemini-keeps-its-subagents-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = {
        world: 'supervisors', scenarioId: 'GEMINI-KEEPS-ITS-SUBAGENTS', seed, engine: 'graph',
        universeRoot: join(universeRoot, String(seed)), recorder: { event: () => {} }, random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
