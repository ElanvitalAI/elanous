import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/desktop/MAP-OPENS-LARGE-BESIDE.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/desktop/MAP-OPENS-LARGE-BESIDE.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MAP-OPENS-LARGE-BESIDE conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
      const runDir = mkdtempSync(join(base, `sim-html-beside-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'desktop',
        packRoot: PACK_ROOT,
        only: 'MAP-OPENS-LARGE-BESIDE',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }, 30_000);
  }

  test('MAP-OPENS-LARGE-BESIDE is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('MAP-OPENS-LARGE-BESIDE');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['desktop/MAP-OPENS-LARGE-BESIDE']?.expect).toBe('green');
  });
});
