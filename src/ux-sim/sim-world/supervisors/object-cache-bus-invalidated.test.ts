import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/object-cache-bus-invalidated.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/object-cache-bus-invalidated.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('OBJECT-CACHE-BUS-INVALIDATED sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: OBJECT-CACHE-BUS-INVALIDATED 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-object-cache-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'OBJECT-CACHE-BUS-INVALIDATED',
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

  test('OBJECT-CACHE-BUS-INVALIDATED is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('OBJECT-CACHE-BUS-INVALIDATED');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/OBJECT-CACHE-BUS-INVALIDATED']?.expect).toBe('green');
  });
});
