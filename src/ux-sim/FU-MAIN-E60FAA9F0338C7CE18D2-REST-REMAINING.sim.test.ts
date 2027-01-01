import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/FU-MAIN-E60FAA9F0338C7CE18D2-REST-REMAINING.js';

const id = 'FU-MAIN-E60FAA9F0338C7CE18D2-REST-REMAINING';

const run = (stateRoot: string, runId: string, seed: number) => runSimWorlds({
  stateRoot, runId, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null,
});

const assertGreen = (result: Awaited<ReturnType<typeof run>>) => {
  expect(result.ok).toBe(true);
  expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
    ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
  ]);
};

test('reserve slots 11 remaining scene is registered and passes the real entrypoint on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'fu-main-e60faa9f-'));
  try {
    assertGreen(await run(join(root, 'first'), 'first', 1));
    assertGreen(await run(join(root, 'second'), 'second', 2));
    const concurrent = await Promise.all([
      run(join(root, 'concurrent-a'), 'concurrent-a', 3),
      run(join(root, 'concurrent-b'), 'concurrent-b', 4),
    ]);
    for (const result of concurrent) assertGreen(result);
    rmSync(join(root, 'first'), { recursive: true, force: true });
    assertGreen(await run(join(root, 'after-cut'), 'after-cut', 5));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
