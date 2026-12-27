import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`enterprise/RTCU-ELEMENT-ANCHOR-STABLE seed=${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'anchor-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'enterprise', only: 'RTCU-ELEMENT-ANCHOR-STABLE', seed,
      engine: 'graph', stateRoot, expectBaseFile: null, runId: `anchor-${seed}`, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine]))
      .toEqual([['RTCU-ELEMENT-ANCHOR-STABLE', 'pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
