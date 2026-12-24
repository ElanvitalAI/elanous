import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { passed } from './GOAL-FU-MAIN-0AC0452E51A1EB5BC87E-PROOF.js';

const id = 'GOAL-FU-MAIN-0AC0452E51A1EB5BC87E-PROOF';

test('requires one passing test and a successful exit', () => {
  expect(passed(0, ' 1 pass\n 0 fail\n')).toBe(true);
  expect(passed(1, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passed(null, ' 1 pass\n 0 fail\n')).toBe(false);
  expect(passed(0, ' 0 pass\n 0 fail\n')).toBe(false);
  expect(passed(0, ' 1 pass\n 1 fail\n')).toBe(false);
  expect(passed(0, '')).toBe(false);
});

test('registered scene runs the real named test', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-0AC0452E51A1EB5BC87E-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-0ac045-'));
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
