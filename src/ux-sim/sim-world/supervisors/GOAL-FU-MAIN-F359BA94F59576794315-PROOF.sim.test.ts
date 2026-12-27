import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { verifyMainTest } from './GOAL-FU-MAIN-F359BA94F59576794315-PROOF.js';

test('named test passes on main', () => {
  expect(verifyMainTest()).toEqual({
    ok: true,
    testFile: 'src/ux-sim/sim-world/desktop/grant-accept-throw-shows-retry.sim.test.ts',
    testName: 'GRANT-ACCEPT-THROW-SHOWS-RETRY',
  });
});

test('recovery proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'GOAL-FU-MAIN-F359BA94F59576794315-PROOF';
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: id,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map((s) => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);
