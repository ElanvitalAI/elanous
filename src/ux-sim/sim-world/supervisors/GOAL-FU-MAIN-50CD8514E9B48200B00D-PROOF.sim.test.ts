import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { testPassed } from './GOAL-FU-MAIN-50CD8514E9B48200B00D-PROOF.js';

const id = 'GOAL-FU-MAIN-50CD8514E9B48200B00D-PROOF';
test('requires positive passing count, successful exit and zero failures', () => {
  expect(testPassed(0, '1 pass\n0 fail')).toBe(true);
  expect(testPassed(1, '1 pass\n0 fail')).toBe(false);
  expect(testPassed(null, '1 pass\n0 fail')).toBe(false);
  expect(testPassed(0, '0 pass\n0 fail')).toBe(false);
  expect(testPassed(0, '')).toBe(false);
  expect(testPassed(0, '1 pass\n1 fail')).toBe(false);
});
test('registered scene runs the named test and conductor recovery', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-50cd-'));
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
