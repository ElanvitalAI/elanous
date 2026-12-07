import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { loadCards } from '../../../judge-butler/cards.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(REPO, 'src/ux-sim/worlds/expect/judge/judge-butler-goal-e4-align.json');

test('JUDGE-BUTLER-GOAL-E4-ALIGN describes both sides of the signing rule', () => {
  const { goalText } = loadCards();
  expect(goalText).toContain('Require the evidence requested by the done-when before signing.');
  expect(goalText).toContain('Otherwise, sign on the baseline and record missing E4 on the same cell.');
});

describe('SIM-WORLD shard: judge/judge-butler-goal-e4-align', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-judge-evidence-gate-s${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'judge',
          packRoot: PACK_ROOT,
          only: 'JUDGE-BUTLER-GOAL-E4-ALIGN',
          seed,
          engine: 'both',
          expectFile: SHARD_EXPECT,
          expectBaseFile: null,
          runDir,
        });
        expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
          'legacy:pass:pass',
          'graph:pass:pass',
        ]);
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    });
  }
});
