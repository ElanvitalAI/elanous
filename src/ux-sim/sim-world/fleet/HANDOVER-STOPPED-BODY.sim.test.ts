import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HANDOVER-STOPPED-BODY.js';

test('fleet/HANDOVER-STOPPED-BODY passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/HANDOVER-STOPPED-BODY.yaml'), 'utf8')).toContain('id: HANDOVER-STOPPED-BODY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/HANDOVER-STOPPED-BODY.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/HANDOVER-STOPPED-BODY']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-handover-stopped-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'HANDOVER-STOPPED-BODY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => undefined }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
