import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './STAGE-CAPACITY-FRONT-RED.js';

test('supervisors/STAGE-CAPACITY-FRONT-RED sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/STAGE-CAPACITY-FRONT-RED.yaml'), 'utf8')).toContain('id: STAGE-CAPACITY-FRONT-RED');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/STAGE-CAPACITY-FRONT-RED.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/STAGE-CAPACITY-FRONT-RED']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['STAGE-CAPACITY-FRONT-RED']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-stage-capacity-front-red-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'STAGE-CAPACITY-FRONT-RED', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
