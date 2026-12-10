import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-contract.js';

const ID = 'GOAL-ELAN-GAP-DSP-3824CD2B53862FFD-PROOF';

test(`${ID} offers requeue-stalled-hand and never names run-doctor`, async () => {
  const scene = simWorldScenarios.find(s => s.id === ID);
  expect(scene).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-gap-dsp-3824-'));
  try {
    const outcome = await scene!.run({ universeRoot, seed: 1, recorder: { event: () => {} } } as never);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
