// SIM-WORLD standalone shard test for MACROPHAGE-HYGIENE-MERGE across seeds 1-5 on legacy & graph.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/macrophage-hygiene-merge.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/macrophage-hygiene-merge.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-WORLD shard: supervisors/macrophage-hygiene-merge', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: MACROPHAGE-HYGIENE-MERGE 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `macrophage-hygiene-merge-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'SUP-MACROPHAGE-HYGIENE-MERGE',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('SUP-MACROPHAGE-HYGIENE-MERGE is registered green in standalone shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('SUP-MACROPHAGE-HYGIENE-MERGE');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/SUP-MACROPHAGE-HYGIENE-MERGE']?.expect).toBe('green');
  });
});
