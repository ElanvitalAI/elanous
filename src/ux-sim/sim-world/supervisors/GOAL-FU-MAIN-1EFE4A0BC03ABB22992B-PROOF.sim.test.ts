import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { passed } from './GOAL-FU-MAIN-1EFE4A0BC03ABB22992B-PROOF.js';

const id = 'GOAL-FU-MAIN-1EFE4A0BC03ABB22992B-PROOF';

test('proof rejects failed, missing, empty, and malformed test results', () => {
  expect(passed(0, ' 1 pass\n 0 fail\n')).toBe(true);
  expect(passed(1, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passed(null, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passed(0, '')).toBe(false);
  expect(passed(0, ' 0 pass\n 0 fail\n')).toBe(false);
  expect(passed(0, ' 1 pass\n 1 fail\n')).toBe(false);
  expect(passed(0, ' 1 pass broken\n 0 fail\n')).toBe(false);
});

test('registered recovery proof runs both actual test paths', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-1EFE4A0BC03ABB22992B-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-1efe-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id,
      expectBaseFile: null, runId: `${id}-test`, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict]))
      .toEqual([[id, 'green', 'pass', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);
