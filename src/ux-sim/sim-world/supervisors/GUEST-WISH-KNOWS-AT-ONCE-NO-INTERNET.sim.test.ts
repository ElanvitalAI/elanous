import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GUEST-WISH-KNOWS-AT-ONCE-NO-INTERNET';

test('the internet scene is registered', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
});

test('the real device door reports connectivity for seeds 1 through 3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'guest-internet-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) { // not-policy: contract seeds
      const summary = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: id,
        expectBaseFile: null, runId: `${id}-${seed}`, stateRoot, packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
      expect(summary.scenarios.map(({ engine, expected, actual, verdict }) => [engine, expected, actual, verdict])).toEqual([
        ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000); // not-policy: six isolated scenario runs
