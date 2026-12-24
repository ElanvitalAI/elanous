import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SUBGRAPH-TAKES-PLAIN-VALUES.js';

test('graph/SUBGRAPH-TAKES-PLAIN-VALUES passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/SUBGRAPH-TAKES-PLAIN-VALUES.yaml'), 'utf8')).toContain('id: SUBGRAPH-TAKES-PLAIN-VALUES');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/SUBGRAPH-TAKES-PLAIN-VALUES.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/SUBGRAPH-TAKES-PLAIN-VALUES']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-plain-values-'));
  try {
    const ctx = {
      world: 'graph', scenarioId: 'SUBGRAPH-TAKES-PLAIN-VALUES', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
