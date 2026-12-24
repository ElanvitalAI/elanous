import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-35FAF1424BEB5BF9E4EC-PROOF.js';

test('main repair proof runs the focused test and conductor retry and harvest', async () => {
  const id = 'GOAL-FU-MAIN-35FAF1424BEB5BF9E4EC-PROOF', root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(doc.entries[`supervisors/${id}`].expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual([id]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-main-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    expect(events.map(e => e.kind)).toEqual(['test.result', 'test.result', 'conductor.retry.placement', 'conductor.harvest.open-pr']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
