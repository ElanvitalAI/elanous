import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { passedNamedTest } from './GOAL-FU-MAIN-7A4A9B8732305F9D6245-PROOF.js';

const id = 'GOAL-FU-MAIN-7A4A9B8732305F9D6245-PROOF';

test('rejects failed, missing, filtered and malformed test results', () => {
  expect(passedNamedTest(0, ' 1 pass\n 0 fail\n')).toBe(true);
  expect(passedNamedTest(1, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passedNamedTest(null, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passedNamedTest(0, '')).toBe(false);
  expect(passedNamedTest(0, ' 0 pass\n 0 fail\n')).toBe(false);
  expect(passedNamedTest(0, ' 1 pass\n 1 fail\n')).toBe(false);
  expect(passedNamedTest(0, ' 11 pass\n 0 fail\n')).toBe(false);
});

test('registered scene runs the named readiness manual test', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-7A4A9B8732305F9D6245-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-readiness-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id,
      expectBaseFile: null, runId: `${id}-test`, stateRoot, isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict]))
      .toEqual([[id, 'green', 'pass', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90_000);
