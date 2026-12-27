import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-52169-PROOF.js';

test('GOAL-LAND-REPAIR-52169-PROOF passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proof-1815-'));
  try {
    const res = await simWorldScenarios[0]!.run({
      world: 'supervisors',
      scenarioId: 'GOAL-LAND-REPAIR-52169-PROOF',
      seed: 1,
      engine: 'legacy',
      universeRoot: root,
      recorder: createSimWorldRecorder({
        dir: join(root, 'rec'),
        world: 'supervisors',
        scenario: 'GOAL-LAND-REPAIR-52169-PROOF',
        engine: 'legacy',
        seed: 1,
      }),
      random: () => 0.5,
      device: () => { throw new Error('unused'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(res).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
