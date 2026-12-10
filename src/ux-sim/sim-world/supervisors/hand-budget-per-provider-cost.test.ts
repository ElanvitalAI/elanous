import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/hand-budget-per-provider-cost.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/hand-budget-per-provider-cost.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('HAND-BUDGET-PER-PROVIDER-COST sim-world conformance', () => {
  for (const seed of [1, 2, 3]) { // 출처: goal contract proof_budget seeds 3
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-hand-budget-provider-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'HAND-BUDGET-PER-PROVIDER-COST',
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

  test('HAND-BUDGET-PER-PROVIDER-COST is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('HAND-BUDGET-PER-PROVIDER-COST');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/HAND-BUDGET-PER-PROVIDER-COST']?.expect).toBe('green');
  });
});
