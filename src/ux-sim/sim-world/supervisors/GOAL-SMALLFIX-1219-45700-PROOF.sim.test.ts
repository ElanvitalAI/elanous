import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as repair } from './GOAL-REPAIR-45700-PROOF.js';
import { simWorldScenarios } from './GOAL-SMALLFIX-1219-45700-PROOF.js';

test('supervisors/GOAL-SMALLFIX-1219-45700-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-SMALLFIX-1219-45700-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-SMALLFIX-1219-45700-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-SMALLFIX-1219-45700-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-SMALLFIX-1219-45700-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-SMALLFIX-1219-45700-PROOF']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-smallfix-45700-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-SMALLFIX-1219-45700-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    const scenarioId = 'GOAL-REPAIR-45700-PROOF';
    expect(repair[0]!.id).toBe(scenarioId);
    expect(await repair[0]!.run({ ...ctx, scenarioId })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
