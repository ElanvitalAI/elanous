import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import { simWorldScenarios } from './FLEET-CANARY-SPOT-DOOR.js';

test('supervisors/FLEET-CANARY-SPOT-DOOR scene and shard', async () => {
  const id = 'FLEET-CANARY-SPOT-DOOR';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const expectation = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(expectation.entries[`supervisors/${id}`].expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual([id]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-canary-scene-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string) => { events.push(kind); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['spot-canary', 'cell-evidence-blocker', 'spot-head-mismatch-rejected', 'implement-drift']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('a thrown evidence check leaves the scene reusable', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-canary-reuse-'));
  const secondUniverseRoot = mkdtempSync(join(tmpdir(), 'spot-canary-reuse-'));
  let throwOnce = true;
  try {
    const ctx = {
      universeRoot,
      recorder: { event: (kind: string) => { if (kind === 'cell-evidence-blocker' && throwOnce) { throwOnce = false; throw new Error('synthetic evidence-check failure'); } } },
    } as unknown as SimWorldScenarioContext;
    await expect(simWorldScenarios[0]!.run(ctx)).rejects.toThrow('synthetic evidence-check failure');
    expect(await simWorldScenarios[0]!.run({
      universeRoot: secondUniverseRoot,
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
    rmSync(secondUniverseRoot, { recursive: true, force: true });
  }
}, 240_000);

test('spot refusals and implement drift keep their actual stages', () => {
  expect(classifyCapsuleStage({ state: 'refused', reason: 'harvest/receipt-unparsed', summary: 'SPOT-DIRECT-BATCH-NO-HARVEST' }))
    .toEqual({ stage: 'S1', reason: 'place/spot-no-harvest', owner: 'OP' });
  expect(classifyCapsuleStage({ state: 'refused', reason: 'pr/head-mismatch', summary: 'spot launch refused: Error: head-mismatch' }))
    .toEqual({ stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' });
  expect(classifyCapsuleStage('Error: head-mismatch'))
    .toEqual({ stage: 'S9', reason: 'pr/head-mismatch', owner: 'OP' });
  expect(classifyCapsuleStage('unknown'))
    .toEqual({ stage: 'unclassified', reason: 'unclassified', owner: 'unclassified' });
});
