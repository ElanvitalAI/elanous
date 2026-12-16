import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF.js';

test('supervisors/GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-work-stimulus-flood-cap-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['work-stimulus.flood-cap']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
