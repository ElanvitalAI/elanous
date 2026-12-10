import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/self-implement/all-elanous-diff-live-arm-scope.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/self-implement/all-elanous-diff-live-arm-scope.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
      const runDir = mkdtempSync(join(base, `sim-arm-scope-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'self-implement',
        packRoot: PACK_ROOT,
        only: 'ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE',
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
    });
  }

  test('ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['self-implement/ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE']?.expect).toBe('green');
  });
});
