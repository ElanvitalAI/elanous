import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './m5-contract-scenes.js';

// Contract proof_budget: one scene per ref, two seeds; assertions run through registry + kernel.
for (const scene of simWorldScenarios) for (const seed of [1, 2]) {
  test(`${scene.id} seed=${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'm5-contract-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: scene.id, engine: 'graph',
        seed, runId: `contract-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
