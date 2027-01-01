import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'PHONE-SHORTCUT-WELCOMES-GUESTS';

test('the phone greeting scene is registered', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
});

test('the phone greeting reaches the displays on both engines, seeds 1–3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'phone-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors', seed, engine: 'both', only: id, expectBaseFile: null,
        runId: `${id}-${seed}`, stateRoot, packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
