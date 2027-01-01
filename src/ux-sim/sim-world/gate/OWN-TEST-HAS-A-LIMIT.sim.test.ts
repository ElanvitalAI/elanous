import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OWN-TEST-HAS-A-LIMIT.js';

test('gate/OWN-TEST-HAS-A-LIMIT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/gate/OWN-TEST-HAS-A-LIMIT.yaml'), 'utf8')).toContain('id: OWN-TEST-HAS-A-LIMIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/gate/OWN-TEST-HAS-A-LIMIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['gate/OWN-TEST-HAS-A-LIMIT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-own-limit-'));
  try {
    const ctx = {
      world: 'gate', scenarioId: 'OWN-TEST-HAS-A-LIMIT', seed: 1, engine: 'gate', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
