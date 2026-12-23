import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

for (const [seed, mode] of [[1, 'on'], [2, 'off']] as const) {
  test(`OP receives fresh turn context with second-turn memory ${mode}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'seat-turn-'));
    try {
      const summary = await runSimWorlds({
        worldId: 'elan-organ', only: 'ELAN-CONTEXT-RECEPTOR-TURN', seed, engine: 'legacy',
        stateRoot: root, runId: 'seat-turn', expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(row => [row.scenario, row.actual])).toEqual([['ELAN-CONTEXT-RECEPTOR-TURN', 'pass']]);
      expect(summary.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
