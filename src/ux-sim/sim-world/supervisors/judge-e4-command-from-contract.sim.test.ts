import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-e4-command-from-contract.js';

test('supervisors/JUDGE-E4-COMMAND-FROM-CONTRACT sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/judge-e4-command-from-contract.yaml'), 'utf8')).toContain('id: JUDGE-E4-COMMAND-FROM-CONTRACT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/judge-e4-command-from-contract.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/JUDGE-E4-COMMAND-FROM-CONTRACT']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['JUDGE-E4-COMMAND-FROM-CONTRACT']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-e4c-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'JUDGE-E4-COMMAND-FROM-CONTRACT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
