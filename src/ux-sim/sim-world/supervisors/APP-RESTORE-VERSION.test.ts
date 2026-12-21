import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/APP-RESTORE-VERSION.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/APP-RESTORE-VERSION.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('APP-RESTORE-VERSION sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-mem-restore-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'APP-RESTORE-VERSION',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.filter(row => row.actual !== 'pass').map(row => [row.engine, row.diffFirstLine])).toEqual([]);
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('APP-RESTORE-VERSION is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('APP-RESTORE-VERSION');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/APP-RESTORE-VERSION']?.expect).toBe('green');
  });
});
