import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import { simWorldScenarios } from '../supervisors/GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
import { canaryScene } from './fleet-canary-after-rail.js';

for (const mode of ['spot','open','fault','short','race','foreign','wrong','drift','retry','one','fixed','busy','slow'] as const) test('rail canary ' + mode, async () => {
  const root = mkdtempSync('/tmp/canary-');
  try { await canaryScene(root,mode); }
  finally { rmSync(root,{ recursive: true, force: true }); }
}, 90000);

test('spot placement still refuses direct local and remote code batches', async () => {
  const events: string[] = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-direct-batch-'));
  try {
    const ctx = { universeRoot, recorder: { event: (id: string) => events.push(id) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('pre-launch evidence corrects stale refusal codes without changing PR failures', () => {
  const state = 'refused';
  expect(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'SPOT-DIRECT-BATCH-NO-HARVEST' }))
    .toEqual({ stage: 'S1', reason: 'place/spot-no-harvest', owner: 'OP' });
  expect(classifyCapsuleStage({ state, reason: 'pr/head-mismatch', summary: 'spot launch refused: Error: head-mismatch' }))
    .toEqual({ stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' });
  expect(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'spot launch refused: Error: repair target #60790: the PR could not be read' }))
    .toEqual({ stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' });
  expect(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'worker failed before receipt' }))
    .toEqual({ stage: 'S10', reason: 'harvest/receipt-unparsed', owner: 'GUARDIAN' });
  expect(classifyCapsuleStage('Error: head-mismatch').stage).toBe('S9');
});
