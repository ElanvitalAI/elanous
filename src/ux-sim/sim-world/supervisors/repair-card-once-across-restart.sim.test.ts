import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-card-once-across-restart.js';

test('supervisors/REPAIR-CARD-ONCE-ACROSS-RESTART passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/repair-card-once-across-restart.yaml'), 'utf8')).toContain('id: REPAIR-CARD-ONCE-ACROSS-RESTART');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/repair-card-once-across-restart.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/REPAIR-CARD-ONCE-ACROSS-RESTART']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-restart-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'REPAIR-CARD-ONCE-ACROSS-RESTART',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    expect(r).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 180_000);
