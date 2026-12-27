import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-demo-scene-5-sim-green.js';

for (const seed of [1, 2]) test(`scene 5: faster repeat and safe recovery (seed ${seed})`, async () => {
  const scene = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'rtcu-scene5-'));
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  try {
    const recorder = { ...createSimWorldRecorder({ dir: root, world: 'desktop', scenario: 'fixture', engine: 'legacy', seed: 1 }), event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) };
    expect(readFileSync(join(import.meta.dir, '../../worlds/packs/desktop/rtcu-demo-scene-5-sim-green.yaml'), 'utf8')).toContain(`id: ${scene.id}`);
    const result = await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed, universeRoot: root,
      random: () => 0, device: () => { throw new Error('no device'); },
      recorder, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    });
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.data.name === 'three bench rows: model, recipe, recipe · the recipe rows are faster')?.data.pass).toBe(true);
    expect(events.filter(e => e.name === 'desktop.expect.plan' && e.data.status === 'draft').length).toBeGreaterThan(0);
    expect(events.filter(e => e.name === 'desktop.expect.plan').every(e => e.data.realInputs === 0)).toBe(true);
    expect(events.at(-1)?.name).toBe('rtcu.demo.scene5');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
