import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/m4-reserved-pool.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/m4-reserved-pool.json');
const temps: string[] = [];

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('M4 reserved-pool sim-world conformance', () => {
  for (const scenario of [
    'M4-RESERVED-POOL-PLACEMENT-SKIP',
    'M4-RESERVED-POOL-SAME-TICK-SCALE-UP',
  ]) {
    for (const seed of [1, 2, 3, 4, 5]) {
      test(`${scenario} seed ${seed} passes on legacy and graph engines`, async () => {
        const runDir = mkdtempSync(join(tmpdir(), `sim-m4-reserved-pool-s${seed}-`));
        temps.push(runDir);
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          only: scenario,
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
      }, 20_000);
    }
  }

  test('placement-skip and same-tick scale-up literals are registered green', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('M4-RESERVED-POOL-PLACEMENT-SKIP');
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('M4-RESERVED-POOL-SAME-TICK-SCALE-UP');
    const entries = (JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string; reason?: string }>;
    }).entries;
    expect(entries?.['supervisors/M4-RESERVED-POOL-PLACEMENT-SKIP']).toMatchObject({
      expect: 'green',
      reason: 'P1: reservedHostId=reserved-r3 is skipped · selectedHostId=eligible-r3 · skippedHostIds=[reserved-r3] · placementCount=1 · reservedDispatchCount=0',
    });
    expect(entries?.['supervisors/M4-RESERVED-POOL-SAME-TICK-SCALE-UP']).toMatchObject({
      expect: 'green',
reason: 'T1: tick=1 · routeHostId=scale-r3 · reservedHostId=reserved-r3 remains excluded · scaleUpCount=1 · scaleUpHostIds=[scale-r3] · placementCount=1 · reservedDispatchCount=0',
    });
  });
});
