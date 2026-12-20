import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF.js';

test('supervisors/GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF.yaml'), 'utf8')).toContain('id: GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF']);
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'sim-req-cells-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-COORD-REQUEST-TO-CELLS-CORE-SPLIT-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
