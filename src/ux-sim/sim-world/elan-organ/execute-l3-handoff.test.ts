import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './execute-l3-handoff.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'execute-l3-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan-organ', only: scene.id, engine: 'graph', seed: 1,
      runId: 'execute-proof', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
