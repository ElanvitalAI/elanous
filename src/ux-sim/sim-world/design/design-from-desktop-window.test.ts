import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scene of ['DESIGN-FROM-DESKTOP-WINDOW', 'FU-EDGE-DESIGN-FROM-DESKTOP-WINDOW']) {
  test(`${scene} runs through the registered design world on both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'design-window-'));
    try {
      const result = await runSimWorlds({ worldId: 'design', seed: 1, engine: 'both', only: scene, stateRoot: root, runId: 'design-window', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', null, null], ['graph', 'pass', null, null],
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120000);
}
