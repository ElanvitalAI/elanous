import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/memory/mc6-concurrent-same-name.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/memory/mc6-concurrent-same-name.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MEMORY-SAME-NAME-WRITE-LOCK sim-world conformance (MC6-CONCURRENT-SAME-NAME)', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: MEMORY-SAME-NAME-WRITE-LOCK 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-mc6-same-name-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'memory',
        packRoot: PACK_ROOT,
        only: 'MC6-CONCURRENT-SAME-NAME',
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

  test('MC6-CONCURRENT-SAME-NAME is registered green in standalone memory pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('MC6-CONCURRENT-SAME-NAME');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['memory/MC6-CONCURRENT-SAME-NAME']?.expect).toBe('green');
  });
});
