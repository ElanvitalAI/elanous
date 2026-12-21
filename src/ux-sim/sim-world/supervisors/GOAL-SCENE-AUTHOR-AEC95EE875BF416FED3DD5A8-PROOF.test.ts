import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-SCENE-AUTHOR-AEC95EE875BF416FED3DD5A8-PROOF.js';

const ONLY = 'GOAL-SCENE-AUTHOR-AEC95EE875BF416FED3DD5A8-PROOF';

test('the supervisors pack registers the desktop update push hint supervisor', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([ONLY]);
});

test('the registered supervisor runs the desktop update push hint scene green', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'desktop-update-hint-supervisor-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: ONLY, engine: 'legacy', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', ONLY + '.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
