import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './UNTRUSTED-GRAPH-CANNOT-EXECUTE.js';

test('graph/UNTRUSTED-GRAPH-CANNOT-EXECUTE passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/UNTRUSTED-GRAPH-CANNOT-EXECUTE.yaml'), 'utf8')).toContain('id: UNTRUSTED-GRAPH-CANNOT-EXECUTE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/UNTRUSTED-GRAPH-CANNOT-EXECUTE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/UNTRUSTED-GRAPH-CANNOT-EXECUTE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-untrusted-'));
  try {
    const ctx = {
      world: 'graph', scenarioId: 'UNTRUSTED-GRAPH-CANNOT-EXECUTE', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 400_000);
