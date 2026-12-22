import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './password-rotation.js';

const cases = simWorldScenarios.map(scene => ({ id: scene.id, world: 'browser' }));
cases.push({ id: 'GOAL-BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-PROOF', world: 'supervisors' });
for (const scene of cases) {
  test(scene.id, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'password-rotation-'));
    try {
      const result = await runSimWorlds({ worldId: scene.world, only: scene.id, engine: 'graph', seed: 1,
        runId: 'password-rotation', stateRoot, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
