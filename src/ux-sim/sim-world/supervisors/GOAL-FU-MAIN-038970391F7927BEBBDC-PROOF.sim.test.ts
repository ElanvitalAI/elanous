import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { verifyMainTest } from './GOAL-FU-MAIN-038970391F7927BEBBDC-PROOF.js';

test('named test passes on main', () => {
  expect(verifyMainTest()).toEqual({
    ok: true,
    testFile: 'src/ux-sim/sim-world/elan-organ/fleet-desktop-capsule-detail.test.ts',
    testName: 'GOAL-FLEET-DESKTOP-CAPSULE-DETAIL-PROOF',
  });
});

test('recovery proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'GOAL-FU-MAIN-038970391F7927BEBBDC-PROOF';
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
