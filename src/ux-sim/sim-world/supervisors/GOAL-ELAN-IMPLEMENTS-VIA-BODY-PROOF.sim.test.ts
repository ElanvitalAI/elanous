import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.js';

test('supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.yaml'), 'utf8')).toContain('id: GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-elan-impl-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
