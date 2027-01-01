import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF.js';

const id = 'GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF';

test('member credits proof runs through the live-eyes door on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'fu-recovery-member-credits-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'fu-recovery-member-credits',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
