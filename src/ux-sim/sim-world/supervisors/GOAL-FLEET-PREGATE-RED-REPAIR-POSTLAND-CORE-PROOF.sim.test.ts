import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF.js';

test.each([3, 7])('seed %i supervisors/GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF sim scenario passes and matches shard', async (seed) => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF.yaml'), 'utf8')).toContain('id: GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-revive-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-FLEET-PREGATE-RED-REPAIR-POSTLAND-CORE-PROOF', seed, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
