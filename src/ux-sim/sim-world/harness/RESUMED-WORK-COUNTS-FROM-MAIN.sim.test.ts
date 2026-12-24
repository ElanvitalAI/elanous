import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RESUMED-WORK-COUNTS-FROM-MAIN.js';

test('harness/RESUMED-WORK-COUNTS-FROM-MAIN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/harness/RESUMED-WORK-COUNTS-FROM-MAIN.yaml'), 'utf8')).toContain('id: RESUMED-WORK-COUNTS-FROM-MAIN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/harness/RESUMED-WORK-COUNTS-FROM-MAIN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['harness/RESUMED-WORK-COUNTS-FROM-MAIN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-resumed-'));
  try {
    const ctx = {
      world: 'harness', scenarioId: 'RESUMED-WORK-COUNTS-FROM-MAIN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 400_000);
