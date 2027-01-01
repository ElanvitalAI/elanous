import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { simWorldScenarios } from './sim-world/supervisors/REVIEW-EXCERPT-NOT-SHOWN.js';
import { runSimWorlds } from './sim-world/kernel.js';

const ids = ['GOAL-LAND-REPAIR-51766-PROOF', 'REVIEW-EXCERPT-NOT-SHOWN'];

test('excerpt review scenes restore a pre-existing config override after both engines run', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(ids);
  const root = mkdtempSync(join(tmpdir(), 'review-excerpt-not-shown-'));
  const previous = join(root, 'outer-config');
  resetElanousConfigDir();
  try {
    setElanousConfigDir(previous, 'flag');
    for (const id of ids) {
      const result = await runSimWorlds({
        stateRoot: join(root, id),
        runId: `review-excerpt-${id}`,
        worldId: 'supervisors',
        only: id,
        seed: 1,
        engine: 'both',
        isolate: 'inline',
        expectBaseFile: null,
      });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      expect(getElanousConfigDirOverride()).toBe(previous);
      expect(getElanousConfigDirOverrideSource()).toBe('flag');
    }
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
