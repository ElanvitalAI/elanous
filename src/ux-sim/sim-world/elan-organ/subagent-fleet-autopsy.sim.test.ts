import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './subagent-fleet-autopsy.js';
import { simWorldScenarios as relayScenes } from './subagent-relay-autopsy.js';

for (const scene of [...simWorldScenarios, ...relayScenes]) {
  test(scene.id, async () => {
    const root = mkdtempSync(join(tmpdir(), 'subagent-autopsy-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: scene.id, engine: 'graph',
        seed: 1, runId: 'autopsy', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60000);
}
