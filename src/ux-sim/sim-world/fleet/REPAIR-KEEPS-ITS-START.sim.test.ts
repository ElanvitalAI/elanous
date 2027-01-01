import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIR-KEEPS-ITS-START.js';

test('fleet/REPAIR-KEEPS-ITS-START passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/REPAIR-KEEPS-ITS-START.yaml'), 'utf8')).toContain('id: REPAIR-KEEPS-ITS-START');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/REPAIR-KEEPS-ITS-START.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/REPAIR-KEEPS-ITS-START']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-start-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'REPAIR-KEEPS-ITS-START', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
