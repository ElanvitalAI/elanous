import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('RF-UNHEALTHY runs through the registered machine-infra world in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rf-unhealthy-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'machine-infra', only: 'RF-UNHEALTHY', seed: 1,
      engine: 'both', expectBaseFile: null, runId: 'rf-unhealthy-test', stateRoot, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([
      ['pass', null], ['pass', null],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
