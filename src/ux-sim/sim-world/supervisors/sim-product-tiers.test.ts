// SIM-WORLD standalone shard test for SIM-PRODUCT-TIERS across seeds 1-5 on legacy & graph.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/sim-product-tiers.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/sim-product-tiers.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-WORLD shard: supervisors/sim-product-tiers', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: SIM-PRODUCT-TIERS 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-product-tiers-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'SUP-SIM-PRODUCT-TIERS',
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

  test('SUP-SIM-PRODUCT-TIERS is registered green in standalone shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('SUP-SIM-PRODUCT-TIERS');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/SUP-SIM-PRODUCT-TIERS']?.expect).toBe('green');
  });
});
