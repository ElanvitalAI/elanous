import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-REPAIR-49359-REST-REMAINING.js';

test('supervisors/LAND-REPAIR-49359-REST-REMAINING reproduces SSH rc 97 and verifies the fixed suite', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/LAND-REPAIR-49359-REST-REMAINING.yaml'), 'utf8'))
    .toContain('id: LAND-REPAIR-49359-REST-REMAINING');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/LAND-REPAIR-49359-REST-REMAINING.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(expected.entries?.['supervisors/LAND-REPAIR-49359-REST-REMAINING']?.expect).toBe('green');
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['LAND-REPAIR-49359-REST-REMAINING']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-repair-49359-'));
  const events: unknown[] = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'LAND-REPAIR-49359-REST-REMAINING', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_kind: string, data: unknown) => events.push(data) }, random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({
      mainFailure: expect.objectContaining({ testFile: 'test/nexus-registry-bindings.test.ts', rc: 97, stage: 'offline' }),
      testUniverse: expect.objectContaining({ outcome: 'green' }),
    })]));
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 180_000);
