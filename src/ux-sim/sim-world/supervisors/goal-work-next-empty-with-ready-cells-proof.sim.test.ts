import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-work-next-empty-with-ready-cells-proof.js';

test('supervisors/GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-work-next-empty-with-ready-cells-proof.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-work-next-empty-with-ready-cells-proof.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-work-next-empty-ready-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-WORK-NEXT-EMPTY-WITH-READY-CELLS-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['work-next.empty-ready']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
