import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A chart block is the same chart in the app and in the terminal', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chart-same-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'CHART-SAME-IN-APP-AND-TERMINAL', stateRoot, runId: 'chart-same', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/CHART-SAME-IN-APP-AND-TERMINAL.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
