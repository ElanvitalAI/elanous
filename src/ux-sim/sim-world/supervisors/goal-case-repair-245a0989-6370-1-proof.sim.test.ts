import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-case-repair-245a0989-6370-1-proof.js';

test('supervisors/GOAL-CASE-REPAIR-245A0989-6370-1-PROOF scene and pack', async () => {
  const id = 'GOAL-CASE-REPAIR-245A0989-6370-1-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-case-repair-245a0989-6370-1-proof.yaml'), 'utf8')).toContain(`id: ${id}`);
  const expectation = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-case-repair-245a0989-6370-1-proof.json'), 'utf8'));
  expect(expectation.entries[`supervisors/${id}`].expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual([id]);

  const universeRoot = mkdtempSync(join(tmpdir(), 'canary-diag-scene-'));
  const events: string[] = [];
  try {
    const ctx = {
      universeRoot,
      engine: 'mock',
      scenarioId: id,
      recorder: { event: (kind: string) => { events.push(kind); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['canary.diagnostic', 'canary.diagnostic', 'canary.diagnostic', 'canary.diagnostic', 'simkit.metric']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
