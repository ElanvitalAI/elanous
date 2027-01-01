import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRAPH-NOTICES-IN-THE-NEW-FORM.js';

test('graph/GRAPH-NOTICES-IN-THE-NEW-FORM passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/GRAPH-NOTICES-IN-THE-NEW-FORM.yaml'), 'utf8')).toContain('id: GRAPH-NOTICES-IN-THE-NEW-FORM');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/GRAPH-NOTICES-IN-THE-NEW-FORM.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/GRAPH-NOTICES-IN-THE-NEW-FORM']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-graph-notices-'));
  try {
    const ctx = {
      world: 'graph', scenarioId: 'GRAPH-NOTICES-IN-THE-NEW-FORM', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
