import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/elanous-mail-plugin.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/elanous-mail-plugin.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('ELANOUS-MAIL-PLUGIN-SUPERVISORS sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: ELANOUS-MAIL-PLUGIN-SUPERVISORS 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-mail-plugin-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'ELANOUS-MAIL-PLUGIN-SUPERVISORS',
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

  test('ELANOUS-MAIL-PLUGIN-SUPERVISORS is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('ELANOUS-MAIL-PLUGIN-SUPERVISORS');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/ELANOUS-MAIL-PLUGIN-SUPERVISORS']?.expect).toBe('green');
  });
});
