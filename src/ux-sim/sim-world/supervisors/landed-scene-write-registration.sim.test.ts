import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LANDED-SCENE-WRITE.js';

test('supervisors/LANDED-SCENE-WRITE sim scenario passes in both engines and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/landed-scene-write.yaml'), 'utf8')).toContain('id: LANDED-SCENE-WRITE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/landed-scene-write.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(doc.entries?.['supervisors/LANDED-SCENE-WRITE']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['LANDED-SCENE-WRITE']);

  for (const engine of ['legacy', 'graph'] as const) {
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-landed-scene-write-${engine}-`));
    const events: Array<{ kind: string; data: unknown }> = [];
    try {
      const ctx = {
        world: 'supervisors',
        scenarioId: 'LANDED-SCENE-WRITE',
        seed: 1,
        engine,
        universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify({ engine, events })).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 60_000);
