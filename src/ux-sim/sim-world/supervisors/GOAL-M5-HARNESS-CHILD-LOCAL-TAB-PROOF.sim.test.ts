import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { realLocalPlacement, simWorldScenarios } from './GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF.js';

test('supervisors/GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF.yaml'), 'utf8')).toContain('id: GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-harness-local-tab-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);

test('supervisors/GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF gives a real local holder an explicit fixture environment', async () => {
  await realLocalPlacement('C1.1');
}, 240_000);
