import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SUBAGENT-TOOLS-PARITY-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-parity-'));
  try {
    expect(await scene.run({ universeRoot: root, world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
      random: () => 0.5, device() { throw new Error('No device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // Explicit subprocess tool-sequence deadline, not a performance assertion.
