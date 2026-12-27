import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PARTS-ONLY-BY-NAME.js';

test('graph/PARTS-ONLY-BY-NAME passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/PARTS-ONLY-BY-NAME.yaml'), 'utf8')).toContain('id: PARTS-ONLY-BY-NAME');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/PARTS-ONLY-BY-NAME.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/PARTS-ONLY-BY-NAME']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-untrusted-'));
  try {
    const ctx = {
      world: 'graph', scenarioId: 'PARTS-ONLY-BY-NAME', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 400_000);
