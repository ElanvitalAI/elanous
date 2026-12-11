import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/cloud-inventory-reconcile.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/cloud-inventory-reconcile.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('CLOUD-INVENTORY-RECONCILE sim-world conformance', () => {
  for (const seed of [1, 2, 3]) { // 출처: goal CONTRACT proof_budget.seeds
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-cloud-inventory-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'CLOUD-INVENTORY-RECONCILE',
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

  test('CLOUD-INVENTORY-RECONCILE is registered green in its pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('CLOUD-INVENTORY-RECONCILE');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries?: Record<string, { expect?: string }> };
    expect(expectJson.entries?.['supervisors/CLOUD-INVENTORY-RECONCILE']?.expect).toBe('green');
  });
});
