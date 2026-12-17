import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TRAIN-MANAGER-STACK-REBIND-LEVER.js';

test('supervisors/TRAIN-MANAGER-STACK-REBIND-LEVER sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TRAIN-MANAGER-STACK-REBIND-LEVER.yaml'), 'utf8')).toContain('id: TRAIN-MANAGER-STACK-REBIND-LEVER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TRAIN-MANAGER-STACK-REBIND-LEVER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/TRAIN-MANAGER-STACK-REBIND-LEVER']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['TRAIN-MANAGER-STACK-REBIND-LEVER']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-train-manager-stack-rebind-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'TRAIN-MANAGER-STACK-REBIND-LEVER', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
