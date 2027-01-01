import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered pulse scene passes through both shipped simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-205471B387CCEB4158F1-REST-OPEN',
      engine: 'both', seed: 1, stateRoot: root, runId: 'pulse-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['FU-MAIN-205471B387CCEB4158F1-REST-OPEN', 'green', 'pass'],
      ['FU-MAIN-205471B387CCEB4158F1-REST-OPEN', 'green', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
