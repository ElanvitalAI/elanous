import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TAKEN-BACK-AND-REPORTED-AGAIN.js';

test('supervisors/TAKEN-BACK-AND-REPORTED-AGAIN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TAKEN-BACK-AND-REPORTED-AGAIN.yaml'), 'utf8')).toContain('id: TAKEN-BACK-AND-REPORTED-AGAIN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TAKEN-BACK-AND-REPORTED-AGAIN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/TAKEN-BACK-AND-REPORTED-AGAIN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-taken-back-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'TAKEN-BACK-AND-REPORTED-AGAIN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
