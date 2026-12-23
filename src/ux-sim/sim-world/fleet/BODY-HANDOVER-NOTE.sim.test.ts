import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BODY-HANDOVER-NOTE.js';

test('fleet/BODY-HANDOVER-NOTE passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/BODY-HANDOVER-NOTE.yaml'), 'utf8')).toContain('id: BODY-HANDOVER-NOTE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/BODY-HANDOVER-NOTE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/BODY-HANDOVER-NOTE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-handover-note-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'BODY-HANDOVER-NOTE', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
