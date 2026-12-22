import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './capsule-spot-union.js';

test('capsule union guardian placement and L2 edges through registered scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-spot-union-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimWorlds({ worldId: 'supervisors', only: scene.id,
        engine: 'graph', seed: 1, runId: scene.id, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
