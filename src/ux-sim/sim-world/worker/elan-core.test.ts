import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const SCENES = ['V5-CORE-LIFE', 'V5-CORE-WARM-LESSON', 'V5-CORE-SELF-DESTRUCT', 'V5-CORE-FLEET-SIX', 'V5-CORE-WORLDS', 'V5-CORE-WEIGHT', 'V5-CORE-GROW', 'V5-CORE-SKILL', 'V5-CORE-PACK', 'V5-CORE-STEER', 'V5-CORE-ARG'];

for (const scene of SCENES) {
  test(`${scene} passes for seeds 1-5 on both engines through the kernel`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-world-elan-core-'));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const result = await runSimWorlds({ worldId: 'worker', seed, engine: 'both', only: scene, stateRoot: root, runId: `elan-${scene}-${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}${row.verdict === 'pass' ? '' : ` ${JSON.stringify(row)}`}`).sort()).toEqual([`${scene}@graph:pass`, `${scene}@legacy:pass`]);
        expect(result.ok).toBe(true);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 180_000);
}
