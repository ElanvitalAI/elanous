import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the LANE-CLASSIFIER-KIT scene classifies card fields through the real lane-triage kit', async () => {
  const cell = 'LANE-CLASSIFIER-KIT';
  const worlds = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'lane-classifier-kit-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds, expectFile: join(worlds, 'expect', 'ops', 'lane-classifier-kit.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});