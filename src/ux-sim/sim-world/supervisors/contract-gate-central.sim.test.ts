import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-gate-central.js';

test('supervisors/CONTRACT-GATE-CENTRAL sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/contract-gate-central.yaml'), 'utf8')).toContain('id: CONTRACT-GATE-CENTRAL');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/contract-gate-central.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/CONTRACT-GATE-CENTRAL']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['CONTRACT-GATE-CENTRAL']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cgc-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'CONTRACT-GATE-CENTRAL', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000);   // five git archives ⊕ three real worker probes (each a real CLI child running SimKit) on a loaded gate host
