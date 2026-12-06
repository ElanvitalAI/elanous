import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './verb-on-hand-tab.js';

test('the shipped hand tab pack passes L1 and L2 on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-on-hand-tab-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimWorlds({ worldId: 'hands', only: scene.id, engine: 'both', seed: 1,
        stateRoot: root, runId: scene.id.toLowerCase(), expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.scenario, row.actual, row.diffFirstLine])).toEqual([
        [scene.id, 'pass', null], [scene.id, 'pass', null],
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
