import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the registered fleet scene observes child compiler admission and refusal through self typecheck', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fleet-child-tsc-slot-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'fleet',
      only: 'FLEET-CHILD-TSC-SLOT',
      engine: 'graph',
      seed: 1,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(({ actual, verdict }) => [actual, verdict])).toEqual([['pass', 'pass']]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 45_000);
