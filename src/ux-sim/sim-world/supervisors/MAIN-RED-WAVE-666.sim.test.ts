import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldScenarios } from './MAIN-RED-WAVE-666.js';

test('supervisors/MAIN-RED-WAVE-666 sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/MAIN-RED-WAVE-666.yaml'), 'utf8');
  expect(pack).toContain('id: MAIN-RED-WAVE-666');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/MAIN-RED-WAVE-666.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/MAIN-RED-WAVE-666']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['MAIN-RED-WAVE-666']);
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'sim-fixed-vm-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'MAIN-RED-WAVE-666', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(Array(2).fill({ type: 'fixed-vm-reuse', data: { month: 13, transitions: 3 } }));
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
