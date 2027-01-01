import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64541-PROOF.js';

test('memory seats and type checks share the real ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-64541-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(await scene.run({ universeRoot: root, world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
      random: () => 0.5, device() { throw new Error('Unexpected device'); },
      readProduct() { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64541 — the production-stop scene bounds child startup and termination separately.
}, 120_000);
