import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TC-MAIL-DRAIN-REFUSAL-MEMORY.js';

test('supervisors/TC-MAIL-DRAIN-REFUSAL-MEMORY sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/TC-MAIL-DRAIN-REFUSAL-MEMORY.yaml'), 'utf8')).toContain('id: TC-MAIL-DRAIN-REFUSAL-MEMORY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/TC-MAIL-DRAIN-REFUSAL-MEMORY.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/TC-MAIL-DRAIN-REFUSAL-MEMORY']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['TC-MAIL-DRAIN-REFUSAL-MEMORY']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tc-drain-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'TC-MAIL-DRAIN-REFUSAL-MEMORY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
