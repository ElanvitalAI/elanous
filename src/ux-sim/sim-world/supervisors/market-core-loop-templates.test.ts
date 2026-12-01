// SIM-WORLD standalone shard test for MARKET-CORE-LOOP-TEMPLATES across seeds 1-5 on legacy & graph.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/market-core-loop-templates.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/market-core-loop-templates.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-WORLD shard: supervisors/market-core-loop-templates', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: MARKET-CORE-LOOP-TEMPLATES 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `market-core-loop-templates-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'MARKET-CORE-LOOP-TEMPLATES-STRICT4',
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

  test('MARKET-CORE-LOOP-TEMPLATES-STRICT4 is registered green in standalone shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('MARKET-CORE-LOOP-TEMPLATES-STRICT4');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/MARKET-CORE-LOOP-TEMPLATES-STRICT4']?.expect).toBe('green');
  });
});
