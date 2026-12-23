import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(
  REPO,
  'src/ux-sim/worlds/expect/supervisors/claude-account-switch-identity-isolation.json',
);

describe('SIM-WORLD shard: supervisors/claude-account-switch-identity-isolation', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-graph-pack-pin-s${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          only: 'CLAUDE-ACCOUNT-SWITCH-IDENTITY-ISOLATION',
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
