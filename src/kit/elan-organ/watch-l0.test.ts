import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { productReader } from '../../ux-sim/sim-world/product-files.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/elan-organ/GOAL-SUBAGENT-VERB-WATCH-L0-PROOF.js';
import { createSimWorldRecorder } from '../../ux-sim/sim-world/recorder.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-l0-'));
  try {
    const recorder = createSimWorldRecorder({ dir: root, world: 'elan-organ', scenario: scene.id, engine: 'legacy', seed: 1 });
    const result = await scene.run({ world: 'elan-organ', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot: root,
      random: () => 0, recorder, device: () => { throw new Error('No UI device required'); },
      readProduct: productReader(join(import.meta.dir, '../../..'), recorder, new Set()) });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
