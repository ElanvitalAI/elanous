import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SWEEP-OPENS-FEW-GOALS.js';

test('supervisors/SWEEP-OPENS-FEW-GOALS passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/SWEEP-OPENS-FEW-GOALS.yaml'), 'utf8')).toContain('id: SWEEP-OPENS-FEW-GOALS');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/SWEEP-OPENS-FEW-GOALS.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/SWEEP-OPENS-FEW-GOALS']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repairs-ahead-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'SWEEP-OPENS-FEW-GOALS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
