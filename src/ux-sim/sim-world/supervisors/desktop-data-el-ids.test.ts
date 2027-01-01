import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/desktop-data-el-ids.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/desktop-data-el-ids.json');
const SCENES = ['DESKTOP-DATA-EL-IDS-SUPERVISORS', 'DESKTOP-DATA-EL-IDS-EDGE', 'DESKTOP-DATA-EL-IDS-UNIVERSE'];

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('supervisors/DESKTOP-DATA-EL-IDS-SUPERVISORS sim-world conformance', () => {
  for (const scene of SCENES) {
    for (const seed of [1, 2, 3]) {
      test(`${scene} seed ${seed} passes on legacy and graph engines`, async () => {
        const runDir = mkdtempSync(join(tmpdir(), `sim-data-el-ids-s${seed}-`));
        temps.push(runDir);
        const out = await runSimWorldPackInProcess({
          world: 'supervisors', packRoot: PACK_ROOT, only: scene, seed, engine: 'both',
          expectFile: SHARD_EXPECT, expectBaseFile: null, runDir,
        });
        expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
      });
    }
  }

  test('all three scenes are registered green in the standalone shard', () => {
    const yaml = readFileSync(SHARD_YAML, 'utf8');
    const expectShard = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const scene of SCENES) {
      expect(yaml).toContain(`id: ${scene}\n`);
      expect(expectShard.entries[`supervisors/${scene}`]?.expect).toBe('green');
    }
  });
});
