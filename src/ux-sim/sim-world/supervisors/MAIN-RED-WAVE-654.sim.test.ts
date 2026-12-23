import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-RED-WAVE-654.js';

test('supervisors/MAIN-RED-WAVE-654 sim scenario passes twice in the same folder', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/MAIN-RED-WAVE-654.yaml'), 'utf8')).toContain('id: MAIN-RED-WAVE-654');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/MAIN-RED-WAVE-654.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/MAIN-RED-WAVE-654']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mrw-654-'));
  try {
    for (const runIdx of [1, 2]) {
      const ctx = { world: 'supervisors', scenarioId: 'MAIN-RED-WAVE-654', seed: runIdx, engine: 'graph', universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
