import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cell-core-proof-at-ready.js';

test('supervisors/CELL-CORE-PROOF-AT-READY sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/cell-core-proof-at-ready.yaml'), 'utf8')).toContain('id: CELL-CORE-PROOF-AT-READY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/cell-core-proof-at-ready.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/CELL-CORE-PROOF-AT-READY']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['CELL-CORE-PROOF-AT-READY']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ccp-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'CELL-CORE-PROOF-AT-READY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000);   // six real CLI runs (bun start ⊕ git archive each) on a loaded gate host
