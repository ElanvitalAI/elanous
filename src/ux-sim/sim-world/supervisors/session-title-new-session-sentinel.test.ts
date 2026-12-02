import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(
  REPO,
  'src/ux-sim/worlds/expect/supervisors/session-title-new-session-sentinel.json',
);

describe('SIM-WORLD shard: supervisors/session-title-new-session-sentinel', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-sess-title-s${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          only: 'SUP-SESSION-TITLE-NEW-SESSION-SENTINEL',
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
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    });
  }
});
