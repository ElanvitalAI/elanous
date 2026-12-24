import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ASK-AGAIN-AFTER-NO-START.js';

test('fleet/ASK-AGAIN-AFTER-NO-START passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/ASK-AGAIN-AFTER-NO-START.yaml'), 'utf8')).toContain('id: ASK-AGAIN-AFTER-NO-START');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/ASK-AGAIN-AFTER-NO-START.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/ASK-AGAIN-AFTER-NO-START']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ends-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'ASK-AGAIN-AFTER-NO-START', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
