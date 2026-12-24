import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-A31051B7E163-PROOF.js';

test('supervisors/GOAL-MAIN-RED-A31051B7E163-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MAIN-RED-A31051B7E163-PROOF.yaml'), 'utf8')).toContain('id: GOAL-MAIN-RED-A31051B7E163-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MAIN-RED-A31051B7E163-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-MAIN-RED-A31051B7E163-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-MAIN-RED-A31051B7E163-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-main-red-a31051b7e163-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-MAIN-RED-A31051B7E163-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
