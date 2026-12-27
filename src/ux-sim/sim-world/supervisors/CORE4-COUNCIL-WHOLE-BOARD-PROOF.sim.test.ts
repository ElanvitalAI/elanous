import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CORE4-COUNCIL-WHOLE-BOARD-PROOF.js';

test('supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF.yaml'), 'utf8')).toContain('id: CORE4-COUNCIL-WHOLE-BOARD-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['CORE4-COUNCIL-WHOLE-BOARD-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-core4-proof-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'CORE4-COUNCIL-WHOLE-BOARD-PROOF', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
