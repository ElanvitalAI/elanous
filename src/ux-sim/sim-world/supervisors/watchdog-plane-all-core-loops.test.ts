import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/watchdog-plane-all-core-loops.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/watchdog-plane-all-core-loops.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('WATCHDOG-PLANE-ALL-CORE-LOOPS sim-world conformance', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes C1 six-loop dead-man and E1 unchanged behavior`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-watchdog-plane-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'WATCHDOG-PLANE-ALL-CORE-LOOPS',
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
    }, 30_000);
  }

  test('WATCHDOG-PLANE-ALL-CORE-LOOPS is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('WATCHDOG-PLANE-ALL-CORE-LOOPS');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/WATCHDOG-PLANE-ALL-CORE-LOOPS']?.expect).toBe('green');
  });
});
