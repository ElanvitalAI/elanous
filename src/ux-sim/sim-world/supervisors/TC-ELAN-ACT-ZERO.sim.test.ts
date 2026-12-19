import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TC-ELAN-ACT-ZERO.js';

test('supervisors/TC-ELAN-ACT-ZERO sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TC-ELAN-ACT-ZERO.yaml'), 'utf8')).toContain('id: TC-ELAN-ACT-ZERO');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TC-ELAN-ACT-ZERO.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/TC-ELAN-ACT-ZERO']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['TC-ELAN-ACT-ZERO']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tc-act-zero-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'TC-ELAN-ACT-ZERO', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
