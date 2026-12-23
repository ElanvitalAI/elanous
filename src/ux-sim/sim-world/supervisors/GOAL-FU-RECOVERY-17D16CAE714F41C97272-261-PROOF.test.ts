import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-17D16CAE714F41C97272-261-PROOF.js';

const ONLY = 'GOAL-FU-RECOVERY-17D16CAE714F41C97272-261-PROOF';

test('the supervisors pack registers the FU-RECOVERY-17D16CAE proof supervisor', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([ONLY]);
});

test('both engines re-verify the NUMGUARD remoteless-checkout regression green', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-recovery-17d16cae-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: ONLY, engine: 'both', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', ONLY + '.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);
