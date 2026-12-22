import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('elan-organ/OFFICE-ELANOUS-ROLLOUT', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-elanous-rollout-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'elan-organ',
      seed: 1,
      engine: 'graph',
      only: 'OFFICE-ELANOUS-ROLLOUT',
      runDir,
      packRoot,
      expectFile: join(packRoot, 'expect/elan-organ/office-elanous-rollout.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: 'OFFICE-ELANOUS-ROLLOUT', verdict: 'pass' })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
